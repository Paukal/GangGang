-- pgTAP: notifications record when they reach the phone; late ones are counted; lock-screen test.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(9);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000051a1', 'a@pd.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000051b1', 'b@pd.test', '{"given_name":"Bob"}');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-0000000051f1', 'PD');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-0000000051f1');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000051f1', '00000000-0000-4000-8000-0000000051a1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000051f1', '00000000-0000-4000-8000-0000000051b1', 'member', 'active');
insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values
  ('00000000-0000-4000-8000-0000000051a1', 'https://push.example/pd-a', 'k', 'a');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;

-- A due delivery for Ann; claiming it gives a "reached the phone" link for that delivery.
insert into public.notification_deliveries (id, club_id, user_id, collapse_key, title, body, url) values
  ('00000000-0000-4000-8000-0000000051d1', '00000000-0000-4000-8000-0000000051f1',
   '00000000-0000-4000-8000-0000000051a1', 'x', 'Hi', 'there', '/');
create temp table claimed as
  select public.claim_push_deliveries((select decrypted_secret from vault.decrypted_secrets where name = 'push_dispatch_secret')) as j;
select public.run_push_action(
  (select e ->> 'reach' from claimed, jsonb_array_elements(j) e
    where e ->> 'id' = '00000000-0000-4000-8000-0000000051d1')
  );
select ok((select reached_at is not null from public.notification_deliveries
            where id = '00000000-0000-4000-8000-0000000051d1'), 'reaching the phone stamps the delivery');

-- Two sent ~15 minutes before they reached the phone, one on time.
insert into public.notification_deliveries (club_id, user_id, collapse_key, title, body, url, status, sent_at, reached_at) values
  ('00000000-0000-4000-8000-0000000051f1', '00000000-0000-4000-8000-0000000051a1', 'l1', 't', 'b', '/', 'sent',
   now() - interval '20 minutes', now() - interval '5 minutes'),
  ('00000000-0000-4000-8000-0000000051f1', '00000000-0000-4000-8000-0000000051a1', 'l2', 't', 'b', '/', 'sent',
   now() - interval '40 minutes', now() - interval '25 minutes'),
  ('00000000-0000-4000-8000-0000000051f1', '00000000-0000-4000-8000-0000000051a1', 'ok', 't', 'b', '/', 'sent',
   now() - interval '10 minutes', now() - interval '10 minutes' + interval '3 seconds'),
  -- Check-ins don't count (they're sent at low priority on purpose).
  ('00000000-0000-4000-8000-0000000051f1', '00000000-0000-4000-8000-0000000051a1', 'checkin', 't', 'b', '/', 'sent',
   now() - interval '50 minutes', now() - interval '5 minutes');
select pg_temp.login('00000000-0000-4000-8000-0000000051a1');
select is((public.push_delay_status('https://push.example/pd-a') ->> 'late')::int, 2, 'late notifications are counted (not check-ins)');
select is((public.push_delay_status('https://push.example/pd-a') ->> 'typical_late_minutes')::int, 15, 'with their typical delay');
select is(public.push_delay_status('https://push.example/pd-a') -> 'test', 'null'::jsonb, 'no lock-screen test yet');

-- Lock-screen test: sent in about a minute, not in the bell.
select public.send_lock_test('https://push.example/pd-a');
select ok((public.push_delay_status('https://push.example/pd-a') -> 'test' ->> 'due_at')::timestamptz > now() + interval '50 seconds',
  'the lock-screen test goes out in about a minute');
select throws_ok($$ select public.send_lock_test('https://push.example/pd-a') $$, 'P0001', null, 'one test at a time');
reset role;
select is((select count(*)::int from public.notifications where user_id = '00000000-0000-4000-8000-0000000051a1'), 0,
  'it isn''t added to Notifications');
update public.notification_deliveries set status = 'sent', sent_at = now() - interval '4 seconds', reached_at = now()
 where user_id = '00000000-0000-4000-8000-0000000051a1' and collapse_key = 'test';
select pg_temp.login('00000000-0000-4000-8000-0000000051a1');
select ok((public.push_delay_status('https://push.example/pd-a') ->> 'last_good_test_at') is not null, 'an on-time test is recorded');

select pg_temp.login('00000000-0000-4000-8000-0000000051b1');
select throws_ok($$ select public.send_lock_test('https://push.example/pd-a') $$, 'P0001', null, 'needs notifications on this device');

select * from finish();
rollback;
