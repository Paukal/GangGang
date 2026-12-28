-- pgTAP: stale sends are rejected before the existing send logic runs.
begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(11);

insert into auth.users (id, email, raw_user_meta_data)
values ('00000000-0000-4000-8000-0000000042a1', 'a@deadline.test', '{"given_name":"Ann"}');
insert into public.clubs (id, name)
values ('00000000-0000-4000-8000-0000000042f1', 'Deadline Club');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-0000000042f1');
insert into public.club_members (club_id, user_id, role, status)
values ('00000000-0000-4000-8000-0000000042f1', '00000000-0000-4000-8000-0000000042a1', 'member', 'active');

create function pg_temp.channel_id(p_slug text) returns uuid language sql as $$
  select id from public.chat_channels
   where club_id = '00000000-0000-4000-8000-0000000042f1' and slug = p_slug
$$;
grant execute on function pg_temp.channel_id(text) to authenticated;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000042a1","role":"authenticated"}', true);

select ok(abs(extract(epoch from (public.chat_server_time() - clock_timestamp()))) < 1,
  'authenticated senders can sample the current database clock');

select throws_ok($$ select public.send_message_before(null, pg_temp.channel_id('general'), 'late') $$,
  'P7501', null, 'a null deadline is rejected');
select throws_ok($$ select public.send_message_before('infinity', pg_temp.channel_id('general'), 'late') $$,
  'P7501', null, 'positive infinity is rejected');
select throws_ok($$ select public.send_message_before('-infinity', pg_temp.channel_id('general'), 'late') $$,
  'P7501', null, 'negative infinity is rejected');
-- The deadline is later than the transaction timestamp but has passed on the wall clock.
select pg_sleep(0.01);
select throws_ok($$ select public.send_message_before(now() + interval '1 millisecond',
  pg_temp.channel_id('general'), 'late') $$, 'P7501', null, 'an elapsed deadline is rejected');
select is((select count(*) from public.chat_messages where channel_id = pg_temp.channel_id('general')
  and body = 'late'), 0::bigint, 'rejected sends do not create a message');

select throws_ok($$ select public.send_message_before(clock_timestamp() + interval '1 minute',
  pg_temp.channel_id('announcements'), 'announcements are admin-only') $$, '42501',
  'Only admins can post announcements', 'channel permissions still apply');
select throws_ok($$ select public.send_message_before(clock_timestamp() + interval '1 minute',
  pg_temp.channel_id('general'), 'invalid timer', p_expires_in => 30) $$, 'P0001', null,
  'timer validation still applies');

select is((public.send_message_before(clock_timestamp() + interval '1 minute', pg_temp.channel_id('general'),
  'timed message', p_client_id => '00000000-0000-4000-8000-0000000042c1', p_expires_in => 60)).expires_at,
  now() + interval '1 minute', 'an authorized send before the deadline keeps its timer');
select is((public.send_message_before(clock_timestamp() + interval '1 minute', pg_temp.channel_id('general'),
  'retried text', p_client_id => '00000000-0000-4000-8000-0000000042c1')).id,
  (select id from public.chat_messages where client_id = '00000000-0000-4000-8000-0000000042c1'),
  'a retry before the deadline returns the existing message');
select throws_ok($$ select public.send_message_before(clock_timestamp() - interval '1 second',
  pg_temp.channel_id('general'), 'retried text', p_client_id => '00000000-0000-4000-8000-0000000042c1') $$,
  'P7501', null, 'a retry after the deadline is rejected before deduplication');

reset role;
select * from finish();
rollback;
