-- How long notifications take to reach the phone. Each push already reports back when it arrives
-- ("phone connected"); that report now also stamps the delivery (reached_at). Android phones that
-- hold notifications back while locked (battery saving) show up as late, and the app then offers
-- the steps to fix it, plus a lock-screen test: a push sent a minute later, while the phone is locked.

alter table public.notification_deliveries add column reached_at timestamptz;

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
      -- (Points at the delivery, so the time it reached the phone is recorded.)
      'reach', public.new_push_action(d.user_id, 'reach', d.id),
      'dismiss', case when d.collapse_key in ('test', 'call', 'checkin') then null
                      else public.new_push_action(d.user_id, 'dismiss', d.id) end,
      'actions', public.push_actions_for(d),
      'subscriptions', (select coalesce(jsonb_agg(jsonb_build_object(
                           'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)), '[]')
                        from public.push_subscriptions s where s.user_id = d.user_id
                          -- Check-ins: never to iPhones (Safari always shows a banner).
                          and (d.collapse_key is distinct from 'checkin'
                               or s.endpoint not like 'https://web.push.apple.com/%')))
      order by (d.collapse_key like 'chat:%' or d.collapse_key = 'call') desc, d.created_at)
    from public.notification_deliveries d where d.id = any (v_ids)), '[]');
end;
$function$;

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
      when 'reach' then
        perform public.mark_phone_reachable();
        update public.notification_deliveries set reached_at = now()
         where id = v_t.target_id and user_id = v_t.user_id and reached_at is null;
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

-- Lock-screen test: sent in about a minute (time to lock the phone); not in the bell.
create function public.send_lock_test()
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_club uuid;
  v_id   uuid;
begin
  select club_id into v_club from public.club_members
   where user_id = v_uid and status in ('active', 'paused')
   order by created_at limit 1;
  if v_club is null then
    raise exception 'Only club members can do this' using errcode = '42501';
  end if;
  if not exists (select 1 from public.push_subscriptions where user_id = v_uid) then
    raise exception 'Turn on notifications on this device first' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.notification_deliveries
              where user_id = v_uid and collapse_key = 'test' and notification_id is null
                and created_at > now() - interval '20 seconds') then
    raise exception 'Wait a few seconds before starting another test' using errcode = 'P0001';
  end if;
  insert into public.notification_deliveries (club_id, user_id, collapse_key, title, body, url, next_attempt_at)
  values (v_club, v_uid, 'test', '🔒 Lock-screen test',
          'It arrived. Open GangGang to see how long it took.', '/settings?locktest=1',
          now() + interval '60 seconds')
  returning id into v_id;
  return v_id;
end;
$$;

-- My notifications in the last 3 days: how many arrived late (over 2 minutes after sending), and
-- the latest lock-screen test.
create function public.push_delay_status()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with mine as (
    select d.*, extract(epoch from (d.reached_at - d.sent_at)) as lag
      from public.notification_deliveries d
     where d.user_id = (select auth.uid())
       and d.created_at > now() - interval '3 days'
  ),
  normal as (
    select * from mine
     where coalesce(collapse_key, '') not in ('test', 'checkin', 'call')
       and reached_at is not null and sent_at is not null
  ),
  test as (
    select * from mine where collapse_key = 'test' and notification_id is null
     order by created_at desc limit 1
  )
  select jsonb_build_object(
    'measured', (select count(*) from normal),
    'late', (select count(*) from normal where lag > 120),
    'last_late_at', (select max(reached_at) from normal where lag > 120),
    'typical_late_minutes', (select round(percentile_cont(0.5) within group (order by lag) / 60)
                               from normal where lag > 120),
    'last_good_test_at', (select max(reached_at) from mine
                           where collapse_key = 'test' and notification_id is null and lag <= 120),
    'test', (select jsonb_build_object('id', t.id, 'created_at', t.created_at, 'due_at',
                                        case when t.sent_at is null then t.next_attempt_at end,
                                        'sent_at', t.sent_at, 'reached_at', t.reached_at,
                                        'status', t.status)
               from test t)
  );
$$;

revoke execute on function public.claim_push_deliveries(text, integer) from public, anon, authenticated;
revoke execute on function public.run_push_action(text) from public, anon, authenticated;
revoke execute on function public.send_lock_test() from public, anon;
revoke execute on function public.push_delay_status() from public, anon;
grant execute on function public.send_lock_test() to authenticated;
grant execute on function public.push_delay_status() to authenticated;
