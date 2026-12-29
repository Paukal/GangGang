-- pgTAP: gamble surprises (bets, payouts, the admin's "every N photos" rule) and top emojis.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(47);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000054a1', 'a@gamble.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000054b1', 'b@gamble.test', '{"given_name":"Bob"}'),
  ('00000000-0000-4000-8000-0000000054c1', 'c@gamble.test', '{"given_name":"Cat"}');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-0000000054f1', 'Gamble Club');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-0000000054f1');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000054f1', '00000000-0000-4000-8000-0000000054a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000054f1', '00000000-0000-4000-8000-0000000054b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000054f1', '00000000-0000-4000-8000-0000000054c1', 'member', 'active');
-- Cat has 10 points, Bob 5.
insert into public.points_ledger (club_id, user_id, kind, delta, points, source, reason) values
  ('00000000-0000-4000-8000-0000000054f1', '00000000-0000-4000-8000-0000000054c1', 'attended', 1, 10, 'admin', 't'),
  ('00000000-0000-4000-8000-0000000054f1', '00000000-0000-4000-8000-0000000054b1', 'attended', 1, 5, 'admin', 't');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.general() returns uuid language sql as $$
  select id from public.chat_channels where club_id = '00000000-0000-4000-8000-0000000054f1' and slug = 'general'
$$;
create function pg_temp.file(p_user uuid, p_file text) returns text language sql as $$
  select '00000000-0000-4000-8000-0000000054f1/' || pg_temp.general() || '/' || p_user || '/' || p_file
$$;
grant execute on function pg_temp.general() to authenticated;
create function pg_temp.photo(p_user text, p_file text) returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('path',
    '00000000-0000-4000-8000-0000000054f1/' || pg_temp.general() || '/' || p_user || '/' || p_file, 'w', 10, 'h', 10))
$$;
grant execute on function pg_temp.photo(text, text) to authenticated;
create function pg_temp.points(p_user uuid) returns int language sql security definer as $$
  select coalesce((select points from public.club_scores_internal('00000000-0000-4000-8000-0000000054f1')
                    where user_id = p_user), 0)
$$;
grant execute on function pg_temp.points(uuid) to authenticated;
create temp table t (k text primary key, id uuid);
grant all on t to authenticated;

insert into storage.objects (bucket_id, name, owner_id)
select 'chat-photos', '00000000-0000-4000-8000-0000000054f1/' || pg_temp.general() || '/' || u || '/' || f, u::uuid
  from (values ('00000000-0000-4000-8000-0000000054b1', 'g1.webp'), ('00000000-0000-4000-8000-0000000054b1', 'p1.webp'),
               ('00000000-0000-4000-8000-0000000054b1', 'p2.webp'), ('00000000-0000-4000-8000-0000000054b1', 'p3.webp'),
               ('00000000-0000-4000-8000-0000000054b1', 'p4.webp'), ('00000000-0000-4000-8000-0000000054c1', 'c1.webp'))
       as x(u, f);

-- ------------------------------------------------------------------ sending a gamble
select pg_temp.login('00000000-0000-4000-8000-0000000054b1');
select throws_ok($$ select public.send_gamble(pg_temp.general(), pg_temp.photo('00000000-0000-4000-8000-0000000054b1', 'g1.webp'),
                     'Where am I?', 'Paris', '', 1::smallint) $$,
  'P0001', 'Both options need text (up to 40 characters)', 'options are required');
insert into t select 'g', (public.send_gamble(pg_temp.general(),
  pg_temp.photo('00000000-0000-4000-8000-0000000054b1', 'g1.webp'), 'Where am I?', 'Paris', 'Rome', 2::smallint)).id;
select ok((select gift from public.chat_messages where id = (select id from t where k = 'g')), 'sent wrapped');
select is(public.gamble_answer((select id from t where k = 'g')), 2::smallint, 'the poster sees the answer');
select throws_ok($$ select public.set_message_gift((select id from t where k = 'g'), false) $$,
  'P0001', 'Gamble surprises stay wrapped', 'can''t be unwrapped for everyone');
select throws_ok($$ select public.place_gamble_bet((select id from t where k = 'g'), 1::smallint, 3) $$,
  'P0001', 'You can''t bet on your own surprise', 'no betting on your own');

select pg_temp.login('00000000-0000-4000-8000-0000000054c1');
select is((select question || ' ' || option_a || '/' || option_b from public.chat_gambles
            where message_id = (select id from t where k = 'g')), 'Where am I? Paris/Rome', 'others see the question');
select throws_ok($$ select correct from public.chat_gambles $$, '42501', null, 'but not the answer column');
select is(public.gamble_answer((select id from t where k = 'g')), null, 'nor through gamble_answer');
select throws_ok($$ select public.place_gamble_bet((select id from t where k = 'g'), 1::smallint, 0) $$,
  'P0001', 'Bet at least 1 point', 'at least 1');
select is((select bets from public.gamble_bet_counts(array[(select id from t where k = 'g')])), null,
  'no bets counted yet');

select throws_ok($$ select public.place_gamble_bet((select id from t where k = 'g'), 1::smallint, 12) $$,
  'P0001', 'You only have 10 points', 'not more than you have');
select is((select row(won, payout)::text from public.place_gamble_bet((select id from t where k = 'g'), 1::smallint, 6)),
  '(f,6)', 'Cat bets 6 on red (wrong): she loses what she bet');
select is(pg_temp.points('00000000-0000-4000-8000-0000000054c1'), 4, 'Cat loses 6');
select is(pg_temp.points('00000000-0000-4000-8000-0000000054b1'), 9, 'Bob (the poster) gets +4: a bet of 6-10 is worth 4');
select throws_ok($$ select public.place_gamble_bet((select id from t where k = 'g'), 2::smallint, 1) $$,
  'P0001', 'You already bet on this one', 'one bet each');

select pg_temp.login('00000000-0000-4000-8000-0000000054a1');
select throws_ok($$ select public.place_gamble_bet((select id from t where k = 'g'), 2::smallint, 1) $$,
  'P0001', 'You only have 0 points', 'no points, no bet');
select is((select count(*)::int from public.chat_gamble_bets), 0, 'results stay hidden before you bet or open it');
select is((select bets from public.gamble_bet_counts(array[(select id from t where k = 'g')])), 1,
  'but you see how many bet');
-- The photo file is locked until you bet (or open it for free with 0 points).
select ok(not public.can_access_chat_photo(pg_temp.file('00000000-0000-4000-8000-0000000054b1', 'g1.webp'), false),
  'an admin who didn''t bet can''t load the photo');
select lives_ok($$ select public.open_gamble_free((select id from t where k = 'g')) $$, 'with 0 points it opens for free');
select ok(public.can_access_chat_photo(pg_temp.file('00000000-0000-4000-8000-0000000054b1', 'g1.webp'), false),
  'then the photo loads');
select throws_ok($$ select public.place_gamble_bet((select id from t where k = 'g'), 2::smallint, 1) $$,
  'P0001', 'You already opened this one for free', 'and no betting after seeing it');
select is((select count(*)::int from public.chat_gamble_bets), 1, 'once opened, everyone''s results show');
select pg_temp.login('00000000-0000-4000-8000-0000000054c1');
select ok(public.can_access_chat_photo(pg_temp.file('00000000-0000-4000-8000-0000000054b1', 'g1.webp'), false),
  'someone who bet can load it');
select pg_temp.login('00000000-0000-4000-8000-0000000054b1');
select is((select count(*)::int from public.chat_gamble_bets), 1, 'the poster sees every bet');
select is((select count(*)::int from public.notifications
            where user_id = '00000000-0000-4000-8000-0000000054b1' and title ilike '%missed your gamble%+4 points'), 1,
  'the poster is told how much they got');

-- ------------------------------------------------------------------ admin converts a photo
select pg_temp.login('00000000-0000-4000-8000-0000000054c1');
insert into t select 'c', (public.send_message(pg_temp.general(), '', null,
  pg_temp.photo('00000000-0000-4000-8000-0000000054c1', 'c1.webp'))).id;
select throws_ok($$ select public.set_message_gamble((select id from t where k = 'c'), 'Q?', 'A', 'B', 1::smallint) $$,
  '42501', 'Only admins can make gamble surprises', 'members can''t convert');
select pg_temp.login('00000000-0000-4000-8000-0000000054a1');
select lives_ok($$ select public.set_message_gamble((select id from t where k = 'c'), 'Who took it?', 'Me', 'You', 1::smallint) $$,
  'an admin can');
select ok((select gift from public.chat_messages where id = (select id from t where k = 'c')), 'now wrapped');
select is(public.gamble_answer((select id from t where k = 'c')), 1::smallint, 'the admin who set it sees the answer');
select pg_temp.login('00000000-0000-4000-8000-0000000054b1');
select ok(not public.can_access_chat_photo(pg_temp.file('00000000-0000-4000-8000-0000000054c1', 'c1.webp'), false),
  'before betting Bob can''t load the photo');
select throws_ok($$ select public.open_gamble_free((select id from t where k = 'c')) $$,
  'P0001', 'You have points: place a bet to open it', 'with points there''s no free open');
select ok((public.place_gamble_bet((select id from t where k = 'c'), 1::smallint, 5)).won, 'Bob guesses right');
select ok(public.can_access_chat_photo(pg_temp.file('00000000-0000-4000-8000-0000000054c1', 'c1.webp'), false),
  'after betting it loads');
select is(pg_temp.points('00000000-0000-4000-8000-0000000054b1'), 14, 'Bob bet 5 and wins 5');
select is(pg_temp.points('00000000-0000-4000-8000-0000000054c1'), 2, 'Cat (the poster) gets −2: a bet of 1-5 is worth 2');
select pg_temp.login('00000000-0000-4000-8000-0000000054c1');
select is((select row(won, stake, payout)::text from public.chat_gamble_bets where message_id = (select id from t where k = 'c')),
  '(t,5,5)', 'Cat sees Bob''s bet and result on her photo');
select pg_temp.login('00000000-0000-4000-8000-0000000054a1');

-- ------------------------------------------------------------------ every N photos rule
select lives_ok($$ select public.set_member_gift_photos('00000000-0000-4000-8000-0000000054f1',
                    '00000000-0000-4000-8000-0000000054b1', true) $$, 'surprises on for Bob');
select lives_ok($$ select public.set_member_gamble_every('00000000-0000-4000-8000-0000000054f1',
                    '00000000-0000-4000-8000-0000000054b1', 2::smallint, 'Is it today?', 'Yes', 'No') $$,
  'every 2nd photo is a gamble');
select pg_temp.login('00000000-0000-4000-8000-0000000054b1');
select is(public.gamble_answer((select id from t where k = 'c')), null, 'others don''t see the answer');
select is((select count(*)::int from public.my_gamble_turn(pg_temp.general())), 0, 'first photo: not a gamble');
select lives_ok($$ select public.send_message(pg_temp.general(), '', null,
                    pg_temp.photo('00000000-0000-4000-8000-0000000054b1', 'p1.webp')) $$, 'a normal photo');
select is((select question from public.my_gamble_turn(pg_temp.general())), 'Is it today?', 'next one asks the admin''s question');
select throws_ok($$ select public.send_message(pg_temp.general(), '', null,
                     pg_temp.photo('00000000-0000-4000-8000-0000000054b1', 'p2.webp')) $$,
  'P7601', 'This photo is a gamble surprise: pick the right answer first', 'a plain send is refused');
insert into t select 'r', (public.send_gamble(pg_temp.general(),
  pg_temp.photo('00000000-0000-4000-8000-0000000054b1', 'p2.webp'), 'ignored', 'x', 'y', 1::smallint)).id;
select is((select question from public.chat_gambles where message_id = (select id from t where k = 'r')),
  'Is it today?', 'uses the admin''s question; Bob picked the answer');

select pg_temp.login('00000000-0000-4000-8000-0000000054a1');
select is(public.gamble_answer((select id from t where k = 'r')), null, 'the admin never sees the answer of a rule gamble');

-- ------------------------------------------------------------------ top emojis
select pg_temp.login('00000000-0000-4000-8000-0000000054c1');
select public.send_message(pg_temp.general(), 'haha 😂😂 nice 👍');
select public.send_message(pg_temp.general(), '😂 🔥');
reset role;
insert into public.chat_reactions (message_id, channel_id, club_id, user_id, emoji)
select (select id from t where k = 'g'), pg_temp.general(), '00000000-0000-4000-8000-0000000054f1',
       '00000000-0000-4000-8000-0000000054c1', '🔥';
select is((select array_agg(emoji || uses order by uses desc, emoji) from public.member_top_emojis(
            '00000000-0000-4000-8000-0000000054f1', '00000000-0000-4000-8000-0000000054c1')),
  array['😂3', '🔥2', '👍1'], 'top 3 from messages and reactions');

select finish();
rollback;
