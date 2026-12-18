-- pgTAP: polls in chat and on events: who can create/vote/resolve, idempotency,
-- options, result posts, deadline closing, notifications.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(35);

-- Club: A admin, B and C members, D paused. E in another club.
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000009a1', 'a@poll.test', '{"full_name":"Ann Admin"}'),
  ('00000000-0000-4000-8000-0000000009b1', 'b@poll.test', '{"full_name":"Bob B"}'),
  ('00000000-0000-4000-8000-0000000009c1', 'c@poll.test', '{"full_name":"Cid C"}'),
  ('00000000-0000-4000-8000-0000000009d1', 'd@poll.test', '{"full_name":"Dee D"}'),
  ('00000000-0000-4000-8000-0000000009e1', 'e@poll.test', '{"full_name":"Eve E"}');
insert into public.clubs (id, name) values
  ('00000000-0000-4000-8000-00000000d0a1', 'Poll Club'),
  ('00000000-0000-4000-8000-00000000d0a9', 'Other Club');
insert into public.club_settings (club_id) values
  ('00000000-0000-4000-8000-00000000d0a1'), ('00000000-0000-4000-8000-00000000d0a9');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-00000000d0a1', '00000000-0000-4000-8000-0000000009a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-00000000d0a1', '00000000-0000-4000-8000-0000000009b1', 'member', 'active'),
  ('00000000-0000-4000-8000-00000000d0a1', '00000000-0000-4000-8000-0000000009c1', 'member', 'active'),
  ('00000000-0000-4000-8000-00000000d0a1', '00000000-0000-4000-8000-0000000009d1', 'member', 'paused'),
  ('00000000-0000-4000-8000-00000000d0a9', '00000000-0000-4000-8000-0000000009e1', 'admin', 'active');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create temp table t (k text primary key, id uuid);
grant all on t to authenticated;
insert into t select 'general', id from public.chat_channels
  where club_id = '00000000-0000-4000-8000-00000000d0a1' and slug = 'general';
insert into t select 'ann', id from public.chat_channels
  where club_id = '00000000-0000-4000-8000-00000000d0a1' and slug = 'announcements';
create function pg_temp.id(p_k text) returns uuid language sql as $$ select id from t where k = p_k $$;
grant execute on function pg_temp.id(text) to authenticated;
create function pg_temp.opt(p_label text) returns uuid language sql as $$
  select o.id from public.poll_options o where o.poll_id = pg_temp.id('p1') and o.label = p_label
$$;
grant execute on function pg_temp.opt(text) to authenticated;

-- C mutes General (no "new poll" notification for them).
insert into public.chat_channel_members (channel_id, user_id, muted)
  values (pg_temp.id('general'), '00000000-0000-4000-8000-0000000009c1', true);

-- ---------------------------------------------------------------- create (chat)
select pg_temp.login('00000000-0000-4000-8000-0000000009b1');
insert into t select 'p1', (public.create_poll('00000000-0000-4000-8000-00000000d0a1',
  '00000000-0000-4000-8000-00000000f0a1', pg_temp.id('general'), null,
  '  Where to?  ', array['Trakai', ' Kaunas ', 'trakai', '', 'Nida'])).id;
select is((select question from public.polls where id = pg_temp.id('p1')), 'Where to?', 'member creates a chat poll (question trimmed)');
select is((select array_agg(label order by position) from public.poll_options where poll_id = pg_temp.id('p1')),
  array['Trakai', 'Kaunas', 'Nida'], 'options trimmed, blanks and case-duplicates dropped, order kept');
select is((select (public.create_poll('00000000-0000-4000-8000-00000000d0a1',
  '00000000-0000-4000-8000-00000000f0a1', pg_temp.id('general'), null, 'Where to?', array['x', 'y'])).id),
  pg_temp.id('p1'), 'same request id returns the same poll');
select throws_ok($$ select public.create_poll('00000000-0000-4000-8000-00000000d0a1', gen_random_uuid(),
  pg_temp.id('general'), null, 'One?', array['only', 'ONLY']) $$, 'P0001', null, 'needs at least 2 different options');
select throws_ok($$ select public.create_poll('00000000-0000-4000-8000-00000000d0a1', gen_random_uuid(),
  pg_temp.id('general'), null, 'Soon?', array['a', 'b'], now() + interval '1 minute') $$,
  'P0001', null, 'deadline must be at least 5 minutes away');
select throws_ok($$ select public.create_poll('00000000-0000-4000-8000-00000000d0a1', gen_random_uuid(),
  pg_temp.id('ann'), null, 'Hm?', array['a', 'b']) $$, '42501', null, 'members cannot poll in announcements');
select throws_ok($$ select public.create_poll('00000000-0000-4000-8000-00000000d0a1', gen_random_uuid(),
  pg_temp.id('general'), gen_random_uuid(), 'Both?', array['a', 'b']) $$, 'P0001', null, 'a poll has exactly one home');
select throws_ok($$ insert into public.polls (club_id, channel_id, request_id, question)
  values ('00000000-0000-4000-8000-00000000d0a1', pg_temp.id('general'), gen_random_uuid(), 'x') $$,
  '42501', null, 'direct inserts are not allowed');

reset role;
select is((select count(*)::int from public.chat_messages
           where payload ->> 'poll_id' = pg_temp.id('p1')::text and body = 'Bob started a poll: Where to?'),
  1, 'a system message announces the poll in the channel');
select is((select array_agg(split_part(p.email, '@', 1) order by p.email) from public.notifications n
           join public.profiles p on p.id = n.user_id where n.dedupe_key = 'poll:' || pg_temp.id('p1')),
  array['a'], 'new poll notifies active members except the creator, paused and muted');

-- ---------------------------------------------------------------- other club
select pg_temp.login('00000000-0000-4000-8000-0000000009e1');
select is((select count(*)::int from public.polls where club_id = '00000000-0000-4000-8000-00000000d0a1'),
  0, 'other clubs cannot see polls');
select throws_ok($$ select public.set_poll_vote(pg_temp.opt('Trakai'), true) $$, '42501', null, 'other clubs cannot vote');
select throws_ok($$ select public.create_poll('00000000-0000-4000-8000-00000000d0a1', gen_random_uuid(),
  pg_temp.id('general'), null, 'Hi?', array['a', 'b']) $$, '42501', null, 'other clubs cannot create polls');

-- ---------------------------------------------------------------- votes
select pg_temp.login('00000000-0000-4000-8000-0000000009c1');
select public.set_poll_vote(pg_temp.opt('Trakai'), true);
select public.set_poll_vote(pg_temp.opt('Trakai'), true);
select public.set_poll_vote(pg_temp.opt('Nida'), true);
select is((select count(*)::int from public.poll_votes where user_id = '00000000-0000-4000-8000-0000000009c1'),
  2, 'several choices; voting twice is a no-op');
select public.set_poll_vote(pg_temp.opt('Nida'), false);
select is((select count(*)::int from public.poll_votes where user_id = '00000000-0000-4000-8000-0000000009c1'),
  1, 'votes can be withdrawn');
select throws_ok($$ insert into public.poll_votes (option_id, poll_id, club_id, user_id)
  values (pg_temp.opt('Kaunas'), pg_temp.id('p1'), '00000000-0000-4000-8000-00000000d0a1', '00000000-0000-4000-8000-0000000009c1') $$,
  '42501', null, 'votes cannot be inserted directly');

select pg_temp.login('00000000-0000-4000-8000-0000000009d1');
select lives_ok($$ select public.set_poll_vote(pg_temp.opt('Trakai'), true) $$, 'paused members can still vote');

-- ---------------------------------------------------------------- add options
select pg_temp.login('00000000-0000-4000-8000-0000000009a1');
select ok((public.add_poll_option(pg_temp.id('p1'), ' Palanga ')).position = 4, 'members add options at the end');
select throws_ok($$ select public.add_poll_option(pg_temp.id('p1'), 'KAUNAS') $$, 'P0001', null, 'no duplicate options');
select throws_ok($$ select public.add_poll_option(pg_temp.id('p1'), '   ') $$, 'P0001', null, 'no empty options');
select public.set_poll_vote(pg_temp.opt('Kaunas'), true);
select public.set_poll_vote(pg_temp.opt('Trakai'), true);

-- ---------------------------------------------------------------- resolve
select pg_temp.login('00000000-0000-4000-8000-0000000009c1');
select throws_ok($$ select public.resolve_poll(pg_temp.id('p1')) $$, '42501', null, 'others cannot resolve');
select throws_ok($$ select public.delete_poll(pg_temp.id('p1')) $$, '42501', null, 'others cannot delete');
select throws_ok($$ update public.polls set resolved_at = now() where id = pg_temp.id('p1') $$,
  '42501', null, 'polls cannot be updated directly');

select pg_temp.login('00000000-0000-4000-8000-0000000009b1');
select ok((public.resolve_poll(pg_temp.id('p1'))).resolved_at is not null, 'the creator resolves');
select lives_ok($$ select public.resolve_poll(pg_temp.id('p1')) $$, 'resolving again is a no-op');
select throws_ok($$ select public.set_poll_vote(pg_temp.opt('Nida'), true) $$, 'P0001', null, 'no votes after resolving');
select throws_ok($$ select public.add_poll_option(pg_temp.id('p1'), 'Later') $$, 'P0001', null, 'no new options after resolving');
reset role;
select is((select array_agg(body) from public.chat_messages
           where payload ->> 'poll_id' = pg_temp.id('p1')::text and body like 'Poll closed:%'),
  array['Poll closed: Where to? → Trakai (3)'], 'one result message with the winner');

-- ---------------------------------------------------------------- deadline
select pg_temp.login('00000000-0000-4000-8000-0000000009a1');
insert into t select 'p2', (public.create_poll('00000000-0000-4000-8000-00000000d0a1', gen_random_uuid(),
  pg_temp.id('general'), null, 'Pizza or sushi?', array['Pizza', 'Sushi'], now() + interval '1 day')).id;
reset role;
select is(public.close_due_polls(now() + interval '2 days'), 1, 'the sweep closes polls past their deadline');
select is(public.close_due_polls(now() + interval '2 days'), 0, 'and is idempotent');
select ok((select resolved_at is not null and resolved_by is null from public.polls where id = pg_temp.id('p2')),
  'deadline-closed polls have no resolver');
select is((select body from public.chat_messages where payload ->> 'poll_id' = pg_temp.id('p2')::text and body like 'Poll closed:%'),
  'Poll closed: Pizza or sushi? → no votes', 'result message mentions when nobody voted');

-- ---------------------------------------------------------------- event polls
reset role;
insert into public.events (id, club_id, request_id, week_start, category, title, starts_at, organizer_id, created_by)
values ('00000000-0000-4000-8000-00000000e0a1', '00000000-0000-4000-8000-00000000d0a1', gen_random_uuid(),
        public.club_week_start('00000000-0000-4000-8000-00000000d0a1', now() + interval '10 days'), 'trip', 'Hike',
        now() + interval '10 days', '00000000-0000-4000-8000-0000000009b1', '00000000-0000-4000-8000-0000000009b1');

select pg_temp.login('00000000-0000-4000-8000-0000000009c1');
select throws_ok($$ select public.create_poll('00000000-0000-4000-8000-00000000d0a1', gen_random_uuid(), null,
  '00000000-0000-4000-8000-00000000e0a1', 'What to bring?', array['Tea', 'Coffee']) $$,
  '42501', null, 'only the organizer or an admin adds event polls');
select pg_temp.login('00000000-0000-4000-8000-0000000009b1');
insert into t select 'p3', (public.create_poll('00000000-0000-4000-8000-00000000d0a1', gen_random_uuid(), null,
  '00000000-0000-4000-8000-00000000e0a1', 'Which trail?', array['Short', 'Long'])).id;
reset role;
select is((select count(*)::int from public.chat_messages where payload ->> 'poll_id' = pg_temp.id('p3')::text),
  0, 'event polls stay on the event page (no chat post)');
select is((select array_agg(url) from public.notifications where dedupe_key = 'poll:' || pg_temp.id('p3')),
  array['/events/00000000-0000-4000-8000-00000000e0a1', '/events/00000000-0000-4000-8000-00000000e0a1'],
  'event poll notifies the event audience (A and C) with a link to the event');

select * from finish();
rollback;
