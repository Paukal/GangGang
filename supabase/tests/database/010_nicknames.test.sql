-- pgTAP: nicknames: who can set them, validation, and that generated messages,
-- notifications, pushes and summaries use them.
begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(21);

-- Club: A admin, B and C members (C joined long ago so pushes reach them). E elsewhere.
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000010a1', 'a@nick.test', '{"given_name":"Ann","family_name":"Admin"}'),
  ('00000000-0000-4000-8000-0000000010b1', 'b@nick.test', '{"given_name":"Bob","family_name":"Brown"}'),
  ('00000000-0000-4000-8000-0000000010c1', 'c@nick.test', '{"given_name":"Cid","family_name":"Cole"}'),
  ('00000000-0000-4000-8000-0000000010e1', 'e@nick.test', '{"given_name":"Eve","family_name":"Else"}');
insert into public.clubs (id, name) values
  ('00000000-0000-4000-8000-0000000010f1', 'Nick Club'),
  ('00000000-0000-4000-8000-0000000010f9', 'Other Club');
insert into public.club_settings (club_id) values
  ('00000000-0000-4000-8000-0000000010f1'), ('00000000-0000-4000-8000-0000000010f9');
insert into public.club_members (club_id, user_id, role, status, created_at) values
  ('00000000-0000-4000-8000-0000000010f1', '00000000-0000-4000-8000-0000000010a1', 'admin', 'active', now() - interval '1 day'),
  ('00000000-0000-4000-8000-0000000010f1', '00000000-0000-4000-8000-0000000010b1', 'member', 'active', now() - interval '1 day'),
  ('00000000-0000-4000-8000-0000000010f1', '00000000-0000-4000-8000-0000000010c1', 'member', 'active', now() - interval '1 day'),
  ('00000000-0000-4000-8000-0000000010f9', '00000000-0000-4000-8000-0000000010e1', 'admin', 'active', now() - interval '1 day');
-- Nicknames cost 2 points: C has 10, A has 10.
insert into public.points_ledger (club_id, user_id, kind, delta, points, source, reason) values
  ('00000000-0000-4000-8000-0000000010f1', '00000000-0000-4000-8000-0000000010c1', 'attended', 1, 10, 'admin', 't'),
  ('00000000-0000-4000-8000-0000000010f1', '00000000-0000-4000-8000-0000000010a1', 'attended', 1, 10, 'admin', 't');
create function pg_temp.points(p_user uuid) returns int language sql security definer as $$
  select coalesce((select points from public.club_scores_internal('00000000-0000-4000-8000-0000000010f1')
                    where user_id = p_user), 0)
$$;
grant execute on function pg_temp.points(uuid) to authenticated;
-- C has a push subscription, so chat messages queue pushes for them.
insert into public.push_subscriptions (user_id, endpoint, p256dh, auth)
values ('00000000-0000-4000-8000-0000000010c1', 'https://push.example/c', 'k', 'a');
-- Profiles get their names from the auth metadata; make sure.
update public.profiles set first_name = 'Bob', last_name = 'Brown' where id = '00000000-0000-4000-8000-0000000010b1';
update public.profiles set first_name = 'Cid', last_name = 'Cole' where id = '00000000-0000-4000-8000-0000000010c1';

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.nick(p_user uuid) returns text language sql as $$
  select nickname from public.profiles where id = p_user
$$;
grant execute on function pg_temp.nick(uuid) to authenticated;

-- ---------------------------------------------------------------- who can set
select pg_temp.login('00000000-0000-4000-8000-0000000010c1');
select lives_ok($$ select public.set_nickname('00000000-0000-4000-8000-0000000010b1', '  Bobby  ') $$,
  'a member sets a fellow member''s nickname');
select is(pg_temp.nick('00000000-0000-4000-8000-0000000010b1'), 'Bobby', 'nickname is trimmed');
select lives_ok($$ select public.set_nickname('00000000-0000-4000-8000-0000000010c1', 'Sid') $$,
  'members set their own nickname');
select throws_ok($$ select public.set_nickname('00000000-0000-4000-8000-0000000010b1', repeat('x', 41)) $$,
  'P0001', null, 'at most 40 characters');
select throws_ok($$ update public.profiles set nickname = 'Hack' where id = '00000000-0000-4000-8000-0000000010c1' $$,
  '42501', null, 'nickname cannot be written directly');

select pg_temp.login('00000000-0000-4000-8000-0000000010e1');
select throws_ok($$ select public.set_nickname('00000000-0000-4000-8000-0000000010b1', 'Stranger') $$,
  '42501', null, 'other clubs cannot set nicknames');
select is(pg_temp.nick('00000000-0000-4000-8000-0000000010b1'), null, 'other clubs cannot read the profile either');

select is(pg_temp.points('00000000-0000-4000-8000-0000000010c1'), 6, 'each change cost 2 points');
select pg_temp.login('00000000-0000-4000-8000-0000000010c1');
select lives_ok($$ select public.set_nickname('00000000-0000-4000-8000-0000000010c1', 'Sid') $$, 'same nickname again');
select is(pg_temp.points('00000000-0000-4000-8000-0000000010c1'), 6, 'is free (nothing changed)');

select pg_temp.login('00000000-0000-4000-8000-0000000010b1');
select throws_ok($$ select public.set_nickname('00000000-0000-4000-8000-0000000010c1', 'Cee') $$,
  'P0001', 'Changing a nickname costs 2 points. You have 0.', 'needs 2 points');

select pg_temp.login('00000000-0000-4000-8000-0000000010a1');
select public.set_nickname('00000000-0000-4000-8000-0000000010c1', '   ');
select is(pg_temp.points('00000000-0000-4000-8000-0000000010a1'), 8, 'clearing someone''s nickname costs 2 too');
select is(pg_temp.nick('00000000-0000-4000-8000-0000000010c1'), null, 'a blank nickname clears it');

-- ---------------------------------------------------------------- name helpers
reset role;
select is(public.member_short_name('00000000-0000-4000-8000-0000000010b1'), 'Bobby', 'short name prefers the nickname');
select is(public.member_short_name('00000000-0000-4000-8000-0000000010c1'), 'Cid', 'short name falls back to the first name');
select is(public.member_full_name('00000000-0000-4000-8000-0000000010c1'), 'Cid Cole', 'full name falls back to first and last name');

-- ---------------------------------------------------------------- generated texts
select pg_temp.login('00000000-0000-4000-8000-0000000010b1');
select public.send_message((select id from public.chat_channels
  where club_id = '00000000-0000-4000-8000-0000000010f1' and slug = 'general'), 'Hi all');
reset role;
select is((select title from public.notification_deliveries
           where user_id = '00000000-0000-4000-8000-0000000010c1' and chat_message_id is not null),
  'Bobby wrote in General', 'chat push titles use the nickname');
select pg_temp.login('00000000-0000-4000-8000-0000000010b1');
select is((select x -> 'last_message' ->> 'sender_first_name' from jsonb_array_elements(public.chat_overview('00000000-0000-4000-8000-0000000010f1')) x
           where x ->> 'slug' = 'general'),
  'Bobby', 'chat previews use the nickname');
select public.create_poll('00000000-0000-4000-8000-0000000010f1', gen_random_uuid(),
  (select id from public.chat_channels where club_id = '00000000-0000-4000-8000-0000000010f1' and slug = 'general'),
  null, 'Tea?', array['Yes', 'No']);
reset role;
select is((select count(*)::int from public.chat_messages where body = 'Bobby started a poll: Tea?'),
  1, 'poll messages use the nickname');

-- Organizer post and weekly summary
insert into public.weeks (club_id, week_start, opens_at, deadline_at, closes_at)
values ('00000000-0000-4000-8000-0000000010f1', '2027-01-04', now(), now() + interval '1 day', now() + interval '6 days');
insert into public.organizer_assignments (club_id, week_id, user_id, source)
select club_id, id, '00000000-0000-4000-8000-0000000010b1', 'rotation' from public.weeks
 where club_id = '00000000-0000-4000-8000-0000000010f1' and week_start = '2027-01-04';
select ok(exists (select 1 from public.chat_messages
                  where club_id = '00000000-0000-4000-8000-0000000010f1' and body like '%Bobby%organiz%'),
  'organizer posts use the nickname');
select is((select x ->> 'nickname' from jsonb_array_elements(public.compute_week_summary(
            (select id from public.weeks where club_id = '00000000-0000-4000-8000-0000000010f1' and week_start = '2027-01-04')
          ) -> 'missing') x where x ->> 'user_id' = '00000000-0000-4000-8000-0000000010b1'),
  'Bobby', 'the "not answered yet" list carries nicknames');

select * from finish();
rollback;
