-- "Phone connected": when an ordinary notification reaches someone's phone, its service worker
-- quietly reports back (a one-time link, like the swipe-away one). Nothing extra is sent or shown
-- to them; others see a grey "phone connected 5 min ago" hint. It is not the green "online" dot.

alter table public.profiles add column reachable_at timestamptz;
grant select (reachable_at) on public.profiles to authenticated;

alter table public.push_action_tokens drop constraint push_action_tokens_action_check;
alter table public.push_action_tokens add constraint push_action_tokens_action_check
  check (action in ('going', 'not_going', 'react', 'read', 'repeat_week', 'coming', 'cant', 'dismiss', 'reach'));

-- Runs as the notification's owner (see run_push_action). At most once a minute.
create function public.mark_phone_reachable()
returns void
language sql
security definer
set search_path = ''
as $$
  update public.profiles set reachable_at = now()
   where id = (select auth.uid())
     and (reachable_at is null or reachable_at < now() - interval '1 minute');
$$;

CREATE OR REPLACE FUNCTION public.run_push_action(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_t   public.push_action_tokens;
  v_msg public.chat_messages;
  v_old text[];
begin
  select * into v_t from public.push_action_tokens
   where token_hash = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex')
     and expires_at > now();
  if v_t.token_hash is null then
    raise exception 'This button has expired' using errcode = 'P0001';
  end if;
  if v_t.action = 'dismiss' then
    -- Claim the token before applying the action. The claim rolls back on error.
    update public.push_action_tokens set used_at = now()
     where token_hash = v_t.token_hash and used_at is null;
    if not found then
      raise exception 'This button has expired' using errcode = 'P0001';
    end if;
  end if;
  v_old := public.act_as_user(v_t.user_id);
  begin
    case v_t.action
      when 'going' then perform public.set_rsvp(v_t.target_id, 'attending');
      when 'not_going' then perform public.set_rsvp(v_t.target_id, 'not_attending');
      when 'react' then perform public.set_reaction(v_t.target_id, '👍');
      when 'read' then
        select * into v_msg from public.chat_messages where id = v_t.target_id;
        if v_msg.id is not null then
          perform public.mark_channel_read(v_msg.channel_id, v_msg.created_at);
        end if;
      when 'repeat_week' then perform public.repeat_last_week(v_t.target_id);
      when 'coming' then perform public.respond_out(v_t.target_id, 'coming');
      when 'cant' then perform public.respond_out(v_t.target_id, 'cant');
      when 'dismiss' then perform public.dismiss_delivery(v_t.target_id);
      when 'reach' then perform public.mark_phone_reachable();
    end case;
  exception when others then
    perform public.stop_acting(v_old);
    raise;
  end;
  perform public.stop_acting(v_old);
  if v_t.action <> 'dismiss' then
    update public.push_action_tokens set used_at = now() where token_hash = v_t.token_hash;
  end if;
  return jsonb_build_object('ok', true, 'action', v_t.action);
end;
$function$;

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
      'reach', public.new_push_action(d.user_id, 'reach', d.user_id),
      'dismiss', case when d.collapse_key in ('test', 'call') then null
                      else public.new_push_action(d.user_id, 'dismiss', d.id) end,
      'actions', public.push_actions_for(d),
      'subscriptions', (select coalesce(jsonb_agg(jsonb_build_object(
                           'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)), '[]')
                        from public.push_subscriptions s where s.user_id = d.user_id))
      order by (d.collapse_key like 'chat:%' or d.collapse_key = 'call') desc, d.created_at)
    from public.notification_deliveries d where d.id = any (v_ids)), '[]');
end;
$function$;

revoke execute on function public.mark_phone_reachable() from public, anon, authenticated;
revoke execute on function public.run_push_action(text) from public, anon, authenticated;
revoke execute on function public.claim_push_deliveries(text, integer) from public, anon, authenticated;
