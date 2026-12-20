-- pgTAP: likes on mood comments.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(17);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000017a1', 'a@likes.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000017b1', 'b@likes.test', '{"given_name":"Bob"}'),
  ('00000000-0000-4000-8000-0000000017c1', 'c@likes.test', '{"given_name":"Cid"}'),
  ('00000000-0000-4000-8000-0000000017e1', 'e@likes.test', '{"given_name":"Eve"}');
insert into public.clubs (id, name) values
  ('00000000-0000-4000-8000-0000000017f1', 'Likes Club'),
  ('00000000-0000-4000-8000-0000000017f9', 'Other Club');
insert into public.club_settings (club_id) values
  ('00000000-0000-4000-8000-0000000017f1'), ('00000000-0000-4000-8000-0000000017f9');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000017f1', '00000000-0000-4000-8000-0000000017a1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000017f1', '00000000-0000-4000-8000-0000000017b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000017f1', '00000000-0000-4000-8000-0000000017c1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000017f9', '00000000-0000-4000-8000-0000000017e1', 'admin', 'active');
insert into public.weeks (id, club_id, week_start, opens_at, deadline_at, closes_at) values
  ('00000000-0000-4000-8000-0000000017d1', '00000000-0000-4000-8000-0000000017f1', date '2026-12-14',
   now() - interval '1 day', now() + interval '1 day', now() + interval '5 days');
insert into public.weekly_moods (week_id, user_id, score, comment, is_visible) values
  ('00000000-0000-4000-8000-0000000017d1', '00000000-0000-4000-8000-0000000017a1', 4, 'Great week', true),
  ('00000000-0000-4000-8000-0000000017d1', '00000000-0000-4000-8000-0000000017b1', 2, 'Meh', true),
  ('00000000-0000-4000-8000-0000000017d1', '00000000-0000-4000-8000-0000000017c1', 3, 'Secret', false);

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;

select pg_temp.login('00000000-0000-4000-8000-0000000017b1');
select is(public.set_mood_like('00000000-0000-4000-8000-0000000017d1', '00000000-0000-4000-8000-0000000017a1', true), 1,
  'members like a comment');
select is(public.set_mood_like('00000000-0000-4000-8000-0000000017d1', '00000000-0000-4000-8000-0000000017a1', true), 1,
  'liking twice counts once');
select throws_ok($$ select public.set_mood_like('00000000-0000-4000-8000-0000000017d1', '00000000-0000-4000-8000-0000000017b1', true) $$,
  'P0001', null, 'not your own');
select throws_ok($$ select public.set_mood_like('00000000-0000-4000-8000-0000000017d1', '00000000-0000-4000-8000-0000000017c1', true) $$,
  '42501', null, 'not hidden moods');
select throws_ok($$ insert into public.mood_comment_likes (week_id, author_id, user_id)
                    values ('00000000-0000-4000-8000-0000000017d1', '00000000-0000-4000-8000-0000000017a1', '00000000-0000-4000-8000-0000000017c1') $$,
  '42501', null, 'likes are only written through the function');

select pg_temp.login('00000000-0000-4000-8000-0000000017c1');
select public.set_mood_like('00000000-0000-4000-8000-0000000017d1', '00000000-0000-4000-8000-0000000017a1', true);
select is((select count(*)::int from public.mood_comment_likes where author_id = '00000000-0000-4000-8000-0000000017a1'), 2,
  'members see the likes');
select is(public.set_mood_like('00000000-0000-4000-8000-0000000017d1', '00000000-0000-4000-8000-0000000017a1', false), 1,
  'and can take theirs back');

select pg_temp.login('00000000-0000-4000-8000-0000000017e1');
select is((select count(*)::int from public.mood_comment_likes), 0, 'other clubs see nothing');
select throws_ok($$ select public.set_mood_like('00000000-0000-4000-8000-0000000017d1', '00000000-0000-4000-8000-0000000017a1', true) $$,
  '42501', null, 'or like');

reset role;
update public.weekly_moods set score = 5 where user_id = '00000000-0000-4000-8000-0000000017a1';
select is((select count(*)::int from public.mood_comment_likes), 1, 'changing only the score keeps likes');
update public.weekly_moods set comment = 'Even better week' where user_id = '00000000-0000-4000-8000-0000000017a1';
select is((select count(*)::int from public.mood_comment_likes), 0, 'new comment text clears them');

-- Reactions (any emoji, one each).
reset role;
delete from public.mood_comment_likes;
select pg_temp.login('00000000-0000-4000-8000-0000000017b1');
select lives_ok($$ select public.set_mood_reaction('00000000-0000-4000-8000-0000000017d1',
  '00000000-0000-4000-8000-0000000017a1', '😂') $$, 'members react to a comment');
select public.set_mood_reaction('00000000-0000-4000-8000-0000000017d1', '00000000-0000-4000-8000-0000000017a1', '🔥');
select is((select string_agg(emoji, '') from public.mood_comment_likes), '🔥', 'one reaction each: a new emoji replaces it');
select throws_ok($$ select public.set_mood_reaction('00000000-0000-4000-8000-0000000017d1',
  '00000000-0000-4000-8000-0000000017a1', 'lol') $$, 'P0001', null, 'only emoji');
select throws_ok($$ select public.set_mood_reaction('00000000-0000-4000-8000-0000000017d1',
  '00000000-0000-4000-8000-0000000017b1', '😂') $$, 'P0001', null, 'not your own comment');
select throws_ok($$ select public.set_mood_reaction('00000000-0000-4000-8000-0000000017d1',
  '00000000-0000-4000-8000-0000000017c1', '😂') $$, '42501', null, 'not hidden comments');
select public.set_mood_reaction('00000000-0000-4000-8000-0000000017d1', '00000000-0000-4000-8000-0000000017a1', null);
select is((select count(*)::int from public.mood_comment_likes), 0, 'null takes it back');

select * from finish();
rollback;
