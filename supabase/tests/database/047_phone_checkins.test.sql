-- pgTAP: silent phone check-ins go only to Android/computer phones of people who share their phone
-- status, aren't in quiet hours or in the app, and weren't heard from recently. The switch stops
-- "phone connected" and clears it.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(10);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000047a1', 'droid@pc.test'),
  ('00000000-0000-4000-8000-0000000047b1', 'iphone@pc.test'),
  ('00000000-0000-4000-8000-0000000047c1', 'off@pc.test'),
  ('00000000-0000-4000-8000-0000000047d1', 'inapp@pc.test'),
  ('00000000-0000-4000-8000-0000000047e1', 'recent@pc.test'),
  ('00000000-0000-4000-8000-0000000047f1', 'quiet@pc.test');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-00000000470c', 'Phone Club');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-00000000470c');
insert into public.club_members (club_id, user_id, role, status)
select '00000000-0000-4000-8000-00000000470c', id, 'member', 'active' from auth.users where email like '%@pc.test';
insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values
  ('00000000-0000-4000-8000-0000000047a1', 'https://fcm.googleapis.com/fcm/send/a', 'k', 'a'),
  ('00000000-0000-4000-8000-0000000047a1', 'https://web.push.apple.com/a-ipad', 'k', 'a'),
  ('00000000-0000-4000-8000-0000000047b1', 'https://web.push.apple.com/b', 'k', 'a'),
  ('00000000-0000-4000-8000-0000000047c1', 'https://fcm.googleapis.com/fcm/send/c', 'k', 'a'),
  ('00000000-0000-4000-8000-0000000047d1', 'https://fcm.googleapis.com/fcm/send/d', 'k', 'a'),
  ('00000000-0000-4000-8000-0000000047e1', 'https://fcm.googleapis.com/fcm/send/e', 'k', 'a'),
  ('00000000-0000-4000-8000-0000000047f1', 'https://fcm.googleapis.com/fcm/send/f', 'k', 'a');
update public.profiles set last_seen_at = now() - interval '1 minute' where id = '00000000-0000-4000-8000-0000000047d1';
update public.profiles set reachable_at = now() - interval '10 minutes' where id = '00000000-0000-4000-8000-0000000047e1';
-- End is exclusive. A fixed 00:00–23:59 interval fails during its final minute.
insert into public.push_settings (user_id, quiet_enabled, quiet_start, quiet_end)
  select '00000000-0000-4000-8000-0000000047f1', true,
         ((now() at time zone timezone) - interval '1 hour')::time,
         ((now() at time zone timezone) + interval '1 hour')::time
    from public.clubs where id = '00000000-0000-4000-8000-00000000470c';

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;

select pg_temp.login('00000000-0000-4000-8000-0000000047c1');
select public.set_phone_presence(false);
reset role;

select public.queue_phone_checkins();
select is((select array_agg(user_id) from public.notification_deliveries
            where collapse_key = 'checkin' and user_id::text like '00000000-0000-4000-8000-000000004%'),
  array['00000000-0000-4000-8000-0000000047a1'::uuid],
  'only Android phones of people who share, aren''t quiet, in the app or recently heard from');
select is((select count(*)::int from public.notifications
            where user_id::text like '00000000-0000-4000-8000-000000004%'), 0, 'check-ins aren''t in Notifications');
select is(public.queue_phone_checkins(), 0, 'no second check-in while one is waiting');

-- Only this test's check-in (seed users may qualify too, depending on the time of day).
create temp table claimed as
  select public.claim_push_deliveries((select decrypted_secret from vault.decrypted_secrets where name = 'push_dispatch_secret')) as j;
select is((select jsonb_array_length(e -> 'subscriptions') from claimed, jsonb_array_elements(j) e
            where e ->> 'collapse_key' = 'checkin'
              and e ->> 'id' in (select id::text from public.notification_deliveries
                                  where user_id = '00000000-0000-4000-8000-0000000047a1')), 1, 'never sent to an iPhone/iPad subscription');
select ok((select e -> 'dismiss' = 'null'::jsonb and e ->> 'reach' ~ '^[0-9a-f]{48}$'
             from claimed, jsonb_array_elements(j) e where e ->> 'collapse_key' = 'checkin'
              and e ->> 'id' in (select id::text from public.notification_deliveries
                                  where user_id = '00000000-0000-4000-8000-0000000047a1')),
  'it carries only the "phone connected" link');
select public.run_push_action((select e ->> 'reach' from claimed, jsonb_array_elements(j) e
                                where e ->> 'collapse_key' = 'checkin'
              and e ->> 'id' in (select id::text from public.notification_deliveries
                                  where user_id = '00000000-0000-4000-8000-0000000047a1')));
select ok((select reachable_at > now() - interval '1 minute' from public.profiles
            where id = '00000000-0000-4000-8000-0000000047a1'), 'the check-in records phone connected');

-- Turned off: real notifications don't record it either, and the old time is cleared.
select pg_temp.login('00000000-0000-4000-8000-0000000047a1');
select public.set_phone_presence(false);
reset role;
select is((select reachable_at from public.profiles where id = '00000000-0000-4000-8000-0000000047a1'), null,
  'turning it off clears phone connected');
-- As run_push_action does: the member's claims, the server's role.
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-0000000047a1')::text, true);
select public.mark_phone_reachable();
select is((select reachable_at from public.profiles where id = '00000000-0000-4000-8000-0000000047a1'), null,
  'and later notifications don''t record it');
select pg_temp.login('00000000-0000-4000-8000-0000000047a1');
select is((select share_phone_presence from public.push_settings), false, 'you can read your setting');
select throws_ok($$ select public.queue_phone_checkins() $$, '42501', null, 'members can''t queue check-ins');

select * from finish();
rollback;
