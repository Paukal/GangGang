-- A closed app's service worker has no login token. Issue a short, single-use
-- capability per subscription for exactly one encrypted message. An unreachable
-- device, delayed push, or failed lookup just gets the usual generic text.
alter table public.push_action_tokens drop constraint push_action_tokens_action_check;
alter table public.push_action_tokens add constraint push_action_tokens_action_check
  check (action in ('going', 'not_going', 'react', 'read', 'repeat_week', 'coming', 'cant', 'dismiss', 'reach', 'preview'));

create function chat_private.issue_preview(d public.notification_deliveries, p_device uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid := d.chat_message_id;
  v_token text;
begin
  if v_id is null and d.notification_id is not null then
    -- Replies, mentions and announcements arrive through the notification queue.
    select split_part(n.dedupe_key, ':', 2)::uuid into v_id
      from public.notifications n
     where n.id = d.notification_id and n.user_id = d.user_id
       and n.category in ('mention', 'announcement')
       and n.dedupe_key ~ '^(mention|reply|announcement):[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';
  end if;
  if v_id is null or not exists (
    select 1 from public.chat_messages m
     where m.id = v_id and m.club_id = d.club_id and m.payload ? 'sealed'
       and m.deleted_at is null and m.expires_at is null and not m.gift and not m.view_once and m.sender_id <> d.user_id
  ) then return null; end if;
  v_token := encode(extensions.gen_random_bytes(24), 'hex') || '.' || p_device;
  insert into public.push_action_tokens (token_hash, user_id, action, target_id, expires_at)
  values (encode(extensions.digest(v_token, 'sha256'), 'hex'), d.user_id, 'preview', v_id,
          clock_timestamp() + interval '2 minutes');
  return jsonb_build_object('token', v_token, 'user', d.user_id, 'message', v_id);
end;
$$;

create function public.claim_chat_preview(p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  t public.push_action_tokens;
  v_result jsonb;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{48}[.][0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    then return null; end if;
  update public.push_action_tokens set used_at = clock_timestamp()
   where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
     and action = 'preview' and expires_at > clock_timestamp() and used_at is null
   returning * into t;
  if not found then return null; end if;
  -- Recheck after dispatch, including sign-out, private channel removal,
  -- channel expiry, deletion and a switch to another account on this phone.
  select jsonb_build_object(
    'id', m.id, 'channel_id', m.channel_id, 'sender_id', m.sender_id,
    'client_id', m.client_id, 'reply_to', coalesce(m.payload->'reply_to', to_jsonb(m.reply_to)),
    'version', coalesce(m.payload->'version', '0'::jsonb), 'sealed', m.payload->'sealed'
  ) into v_result
  from public.chat_messages m
  join public.push_subscriptions s on s.id = split_part(p_token, '.', 2)::uuid and s.user_id = t.user_id
  join public.club_members cm on cm.club_id = m.club_id and cm.user_id = t.user_id and cm.status = 'active'
  where m.id = t.target_id and m.kind = 'user' and m.sender_id <> t.user_id
    and m.payload ? 'sealed' and m.deleted_at is null and m.expires_at is null and not m.gift and not m.view_once
    and exists (select 1 from chat_private.recipients(m.channel_id) r where r.user_id = t.user_id);
  return v_result;
end;
$$;

-- Keep all existing delivery behaviour. Only the per-device data gains an optional token.
CREATE OR REPLACE FUNCTION public.claim_push_deliveries(p_secret text, p_limit integer DEFAULT 100)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_ids uuid[];
begin
  perform public.check_dispatch_secret(p_secret);
  -- Chat messages already read in the app (or the chat is open right now): no push.
  update public.notification_deliveries d
     set status = 'skipped', last_error = 'read in the app'
   where d.status in ('pending', 'sending') and d.next_attempt_at <= now()
     and d.chat_message_id is not null
     and exists (select 1 from public.chat_messages m
                  where m.id = d.chat_message_id
                    and (public.is_viewing_chat(m.channel_id, d.user_id)
                         or exists (select 1 from public.chat_read_states rs
                                     where rs.channel_id = m.channel_id and rs.user_id = d.user_id
                                       and rs.last_read_at >= m.created_at)));
  update public.notification_deliveries d
     set status = 'skipped', last_error = 'no subscriptions'
   where d.status in ('pending', 'sending') and d.next_attempt_at <= now()
     and not exists (select 1 from public.push_subscriptions s where s.user_id = d.user_id);
  select coalesce(array_agg(id), '{}') into v_ids from (
    select id from public.notification_deliveries
     where status in ('pending', 'sending') and next_attempt_at <= now()
     order by (collapse_key like 'chat:%' or collapse_key = 'call') desc, created_at
     limit least(greatest(coalesce(p_limit, 100), 1), 500)
     for update skip locked) x;
  update public.notification_deliveries
     set status = 'sending', attempts = attempts + 1, next_attempt_at = now() + interval '5 minutes'
   where id = any (v_ids);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', d.id, 'title', d.title, 'body', d.body, 'url', d.url, 'collapse_key', d.collapse_key,
      'badge', public.badge_count(d.user_id),
      'group_count', d.group_count, 'group_label', d.group_label,
      -- Swiping the notification away on the phone marks it read in the app.
      -- Reaching the phone: its service worker reports back quietly ("phone connected").
      'reach', public.new_push_action(d.user_id, 'reach', d.id),
      'dismiss', case when d.collapse_key in ('test', 'call', 'checkin') then null
                      else public.new_push_action(d.user_id, 'dismiss', d.id) end,
      'actions', public.push_actions_for(d),
      'subscriptions', (select coalesce(jsonb_agg(jsonb_build_object(
                           'preview', chat_private.issue_preview(d, s.id),
                           'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)), '[]')
                        from public.push_subscriptions s where s.user_id = d.user_id
                          -- Check-ins: never to iPhones (Safari always shows a banner).
                          and (d.collapse_key is distinct from 'checkin'
                               or s.endpoint not like 'https://web.push.apple.com/%')))
      order by (d.collapse_key like 'chat:%' or d.collapse_key = 'call') desc, d.created_at)
    from public.notification_deliveries d where d.id = any (v_ids)), '[]');
end;
$function$;

revoke all on function chat_private.issue_preview(public.notification_deliveries, uuid)
  from public, anon, authenticated;
revoke all on function public.claim_chat_preview(text), public.claim_push_deliveries(text, integer)
  from public, anon, authenticated;
grant execute on function public.claim_chat_preview(text), public.claim_push_deliveries(text, integer)
  to service_role;
