-- pgTAP: comments and reactions on moods, chat wallpaper photos, past events for admins.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(20);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000044a1', 'a@mc.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000044b1', 'b@mc.test', '{"given_name":"Bob"}'),
  ('00000000-0000-4000-8000-0000000044c1', 'c@mc.test', '{"given_name":"Cid"}'),
  ('00000000-0000-4000-8000-0000000044d1', 'd@mc.test', '{"given_name":"Dan"}'),
  ('00000000-0000-4000-8000-0000000044e1', 'e@mc.test', '{"given_name":"Eve"}');
insert into public.clubs (id, name) values
  ('00000000-0000-4000-8000-0000000044f1', 'Mood Club'), ('00000000-0000-4000-8000-0000000044f9', 'Other');
insert into public.club_settings (club_id) values
  ('00000000-0000-4000-8000-0000000044f1'), ('00000000-0000-4000-8000-0000000044f9');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000044f1', '00000000-0000-4000-8000-0000000044a1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000044f1', '00000000-0000-4000-8000-0000000044b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000044f1', '00000000-0000-4000-8000-0000000044c1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000044f1', '00000000-0000-4000-8000-0000000044d1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000044f9', '00000000-0000-4000-8000-0000000044e1', 'admin', 'active');
insert into public.weeks (id, club_id, week_start, opens_at, deadline_at, closes_at) values
  ('00000000-0000-4000-8000-0000000044d9', '00000000-0000-4000-8000-0000000044f1', date '2026-12-14',
   now() - interval '1 day', now() + interval '1 day', now() + interval '5 days');
-- Ann: mood without a text. Cid: hidden mood.
insert into public.weekly_moods (week_id, user_id, score, comment, is_visible) values
  ('00000000-0000-4000-8000-0000000044d9', '00000000-0000-4000-8000-0000000044a1', 4, null, true),
  ('00000000-0000-4000-8000-0000000044d9', '00000000-0000-4000-8000-0000000044c1', 2, 'secret', false);

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;

-- Reactions on a mood without a text.
select pg_temp.login('00000000-0000-4000-8000-0000000044b1');
select lives_ok($$ select public.set_mood_reaction('00000000-0000-4000-8000-0000000044d9', '00000000-0000-4000-8000-0000000044a1', '🔥') $$,
  'react to a mood without a text');
select throws_ok($$ select public.set_mood_reaction('00000000-0000-4000-8000-0000000044d9', '00000000-0000-4000-8000-0000000044c1', '🔥') $$,
  '42501', null, 'not to a hidden mood');

-- Comments.
select is((public.add_mood_reply('00000000-0000-4000-8000-0000000044d9', '00000000-0000-4000-8000-0000000044a1', '  Nice one  ')).body,
  'Nice one', 'members comment on a mood (trimmed)');
select throws_ok($$ select public.add_mood_reply('00000000-0000-4000-8000-0000000044d9', '00000000-0000-4000-8000-0000000044a1', '   ') $$,
  'P0001', null, 'not empty');
select throws_ok($$ select public.add_mood_reply('00000000-0000-4000-8000-0000000044d9', '00000000-0000-4000-8000-0000000044c1', 'hi') $$,
  '42501', null, 'not on hidden moods');
select throws_ok($$ insert into public.mood_replies (week_id, author_id, user_id, body)
                    values ('00000000-0000-4000-8000-0000000044d9', '00000000-0000-4000-8000-0000000044a1', '00000000-0000-4000-8000-0000000044b1', 'x') $$,
  '42501', null, 'comments are only written through the function');
reset role;
select is((select array_agg(user_id) from public.notifications where dedupe_key like 'mood-reply:%'),
  array['00000000-0000-4000-8000-0000000044a1']::uuid[], 'the mood''s owner is told');

-- The owner answers: the commenter is told.
select pg_temp.login('00000000-0000-4000-8000-0000000044a1');
select public.add_mood_reply('00000000-0000-4000-8000-0000000044d9', '00000000-0000-4000-8000-0000000044a1', 'Thanks!');
select is((select count(*)::int from public.mood_replies), 2, 'the owner sees the comments');
reset role;
select is((select count(*)::int from public.notifications
            where dedupe_key like 'mood-reply:%' and user_id = '00000000-0000-4000-8000-0000000044b1'),
  1, 'the owner''s answer tells the others who commented');

-- Deleting: own comment, or admin.
select pg_temp.login('00000000-0000-4000-8000-0000000044c1');
select throws_ok(format('select public.delete_mood_reply(%L)',
  (select id from public.mood_replies where body = 'Nice one')), '42501', null, 'not someone else''s comment');
select pg_temp.login('00000000-0000-4000-8000-0000000044d1');
select lives_ok(format('select public.delete_mood_reply(%L)',
  (select id from public.mood_replies where body = 'Nice one')), 'admins remove any comment');

select pg_temp.login('00000000-0000-4000-8000-0000000044e1');
select is((select count(*)::int from public.mood_replies), 0, 'other clubs see no comments');

-- Hiding the mood hides its comments from others and clears reactions.
reset role;
update public.weekly_moods set is_visible = false
 where user_id = '00000000-0000-4000-8000-0000000044a1';
select pg_temp.login('00000000-0000-4000-8000-0000000044b1');
select is((select count(*)::int from public.mood_replies), 0, 'a hidden mood''s comments are hidden');
reset role;
select is((select count(*)::int from public.mood_comment_likes
            where author_id = '00000000-0000-4000-8000-0000000044a1'), 0, 'and its reactions cleared');

-- Chat wallpaper.
insert into public.chat_channels (id, club_id, slug, name, kind) values
  ('00000000-0000-4000-8000-0000000044c9', '00000000-0000-4000-8000-0000000044f1', 'mc-general', 'General', 'public');
insert into storage.objects (bucket_id, name, owner) values
  ('avatars', '00000000-0000-4000-8000-0000000044b1/wall-x.jpg', '00000000-0000-4000-8000-0000000044b1');
select pg_temp.login('00000000-0000-4000-8000-0000000044b1');
select throws_ok($$ select public.set_channel_wallpaper('00000000-0000-4000-8000-0000000044c9', '00000000-0000-4000-8000-0000000044a1/x.jpg') $$,
  'P0001', null, 'only your own uploaded photo');
select public.set_channel_wallpaper('00000000-0000-4000-8000-0000000044c9', '00000000-0000-4000-8000-0000000044b1/wall-x.jpg');
select is((select wallpaper_path from public.chat_channels where id = '00000000-0000-4000-8000-0000000044c9'),
  '00000000-0000-4000-8000-0000000044b1/wall-x.jpg', 'any member sets a chat''s wallpaper');
select pg_temp.login('00000000-0000-4000-8000-0000000044e1');
select throws_ok($$ select public.set_channel_wallpaper('00000000-0000-4000-8000-0000000044c9', null) $$,
  '42501', null, 'other clubs can''t');

-- Past events: admins only, and nobody is notified.
select pg_temp.login('00000000-0000-4000-8000-0000000044d1');
select lives_ok($$ select public.create_event('00000000-0000-4000-8000-0000000044f1', gen_random_uuid(), 'other', 'Old party', '',
  now() - interval '30 days', null, '', null, null) $$, 'admins add an event that already happened');
reset role;
select is((select count(*)::int from public.notifications where category = 'event_created'), 0,
  'a past event notifies nobody');
select pg_temp.login('00000000-0000-4000-8000-0000000044b1');
select throws_ok($$ select public.create_event('00000000-0000-4000-8000-0000000044f1', gen_random_uuid(), 'other', 'Old party', '',
  now() - interval '30 days', null, '', null, null) $$, null, null, 'members can''t');

select * from finish();
rollback;
