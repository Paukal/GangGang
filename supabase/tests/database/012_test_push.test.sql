-- pgTAP: send_test_push: needs a device, queues one push, rate limited.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(5);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000012a1', 'a@testpush.test'),
  ('00000000-0000-4000-8000-0000000012e1', 'e@testpush.test');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-0000000012f1', 'Push Club');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-0000000012f1');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000012f1', '00000000-0000-4000-8000-0000000012a1', 'member', 'active');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;

select pg_temp.login('00000000-0000-4000-8000-0000000012a1');
select throws_ok($$ select public.send_test_push() $$, 'P0001', 'Turn on notifications on this device first',
  'needs a push subscription');

reset role;
insert into public.push_subscriptions (user_id, endpoint, p256dh, auth)
values ('00000000-0000-4000-8000-0000000012a1', 'https://push.example/a', 'k', 'a');
select pg_temp.login('00000000-0000-4000-8000-0000000012a1');
select lives_ok($$ select public.send_test_push() $$, 'members send themselves a test');
select throws_ok($$ select public.send_test_push() $$, 'P0001', null, 'rate limited');

reset role;
select is((select count(*)::int from public.notification_deliveries
           where user_id = '00000000-0000-4000-8000-0000000012a1' and title = 'Test notification'), 1,
  'one push is queued');

select pg_temp.login('00000000-0000-4000-8000-0000000012e1');
select throws_ok($$ select public.send_test_push() $$, '42501', null, 'non-members cannot');

select * from finish();
rollback;
