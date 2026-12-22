-- Silent phone check-ins: every 30 minutes, Android phones that haven't been heard from get a
-- check-in push. The service worker shows a silent notification, reports "phone connected" and
-- closes it straight away: nothing in the app's Notifications, no badge, no sound. Not for iPhones
-- (Safari would show a banner), not during quiet hours, not while someone is in the app.
-- Members can turn it off: push_settings.share_phone_presence ("Show when my phone is connected"),
-- which also stops the "phone connected" hint and clears it.

alter table public.push_settings add column share_phone_presence boolean not null default true;
grant select (share_phone_presence) on public.push_settings to authenticated;

create function public.set_phone_presence(p_share boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  insert into public.push_settings (user_id, share_phone_presence)
  values (v_uid, coalesce(p_share, true))
  on conflict (user_id) do update set share_phone_presence = excluded.share_phone_presence;
  if not coalesce(p_share, true) then
    update public.profiles set reachable_at = null where id = v_uid;
  end if;
end;
$$;

CREATE OR REPLACE FUNCTION public.mark_phone_reachable()
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  update public.profiles set reachable_at = now()
   where id = (select auth.uid())
     and (reachable_at is null or reachable_at < now() - interval '1 minute')
     and coalesce((select s.share_phone_presence from public.push_settings s
                    where s.user_id = (select auth.uid())), true);
$function$;

-- Every 30 minutes (cron). One check-in per person who: is an active member, shares phone status,
-- has an Android/computer push subscription, isn't in quiet hours, isn't in the app, and hasn't
-- been heard from in the last 25 minutes (real notifications count).
create function public.queue_phone_checkins()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  delete from public.notification_deliveries
   where collapse_key = 'checkin' and created_at < now() - interval '1 hour';
  insert into public.notification_deliveries (club_id, user_id, collapse_key, title, body)
  select distinct on (m.user_id) m.club_id, m.user_id, 'checkin', 'Check-in', ''
    from public.club_members m
    join public.profiles p on p.id = m.user_id
   where m.status = 'active'
     and coalesce((select s.share_phone_presence from public.push_settings s where s.user_id = m.user_id), true)
     and exists (select 1 from public.push_subscriptions ps
                  where ps.user_id = m.user_id and ps.endpoint not like 'https://web.push.apple.com/%')
     and not public.in_quiet_hours(m.user_id)
     and (p.reachable_at is null or p.reachable_at < now() - interval '25 minutes')
     and (p.last_seen_at is null or p.last_seen_at < now() - interval '5 minutes')
     and not exists (select 1 from public.notification_deliveries d
                      where d.user_id = m.user_id and d.collapse_key = 'checkin'
                        and d.status in ('pending', 'sending'))
   order by m.user_id, m.created_at;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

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

select cron.schedule('ganggang-phone-checkins', '*/30 * * * *', 'select public.queue_phone_checkins()');

revoke execute on function public.queue_phone_checkins() from public, anon, authenticated;
revoke execute on function public.mark_phone_reachable() from public, anon, authenticated;
revoke execute on function public.claim_push_deliveries(text, integer) from public, anon, authenticated;
revoke execute on function public.set_phone_presence(boolean) from public, anon;
grant execute on function public.set_phone_presence(boolean) to authenticated;
