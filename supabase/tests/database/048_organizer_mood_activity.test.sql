-- pgTAP: admins set an event's organizer; mood comments and reactions show in Latest activity;
-- changing a chat's wallpaper or photo posts a system line in that chat.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(12);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000048a1', 'a@oma.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000048b1', 'b@oma.test', '{"given_name":"Oskaras"}'),
  ('00000000-0000-4000-8000-0000000048c1', 'c@oma.test', '{"given_name":"Cid"}'),
  ('00000000-0000-4000-8000-0000000048e1', 'e@oma.test', '{"given_name":"Eve"}');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-0000000048f1', 'OMA');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-0000000048f1');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000048f1', '00000000-0000-4000-8000-0000000048a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000048f1', '00000000-0000-4000-8000-0000000048b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000048f1', '00000000-0000-4000-8000-0000000048c1', 'member', 'active');
insert into public.weeks (id, club_id, week_start, opens_at, deadline_at, closes_at) values
  ('00000000-0000-4000-8000-0000000048d9', '00000000-0000-4000-8000-0000000048f1', date '2026-12-14',
   now() - interval '1 day', now() + interval '1 day', now() + interval '5 days');
insert into public.weekly_moods (week_id, user_id, score, comment, is_visible) values
  ('00000000-0000-4000-8000-0000000048d9', '00000000-0000-4000-8000-0000000048c1', 4, 'good', true);
insert into public.events (id, club_id, request_id, week_start, category, title, starts_at, organizer_id, created_by)
values ('00000000-0000-4000-8000-0000000048e9', '00000000-0000-4000-8000-0000000048f1', gen_random_uuid(),
        date '2026-12-14', 'weekly', 'Bowling', now() - interval '5 days',
        '00000000-0000-4000-8000-0000000048a1', '00000000-0000-4000-8000-0000000048a1');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;

-- ---------------------------------------------------------------- organizer
select pg_temp.login('00000000-0000-4000-8000-0000000048b1');
select throws_ok($$ select public.set_event_organizer('00000000-0000-4000-8000-0000000048e9', '00000000-0000-4000-8000-0000000048b1') $$,
  '42501', null, 'members can''t change the organizer');
select pg_temp.login('00000000-0000-4000-8000-0000000048a1');
select throws_ok($$ select public.set_event_organizer('00000000-0000-4000-8000-0000000048e9', '00000000-0000-4000-8000-0000000048e1') $$,
  'P0001', null, 'the organizer must be a club member');
select public.set_event_organizer('00000000-0000-4000-8000-0000000048e9', '00000000-0000-4000-8000-0000000048b1');
reset role;
select is((select organizer_id from public.events where id = '00000000-0000-4000-8000-0000000048e9'),
  '00000000-0000-4000-8000-0000000048b1'::uuid, 'an admin sets a different organizer on a past event');

-- ---------------------------------------------------------------- mood activity
insert into public.mood_replies (week_id, author_id, user_id, body) values
  ('00000000-0000-4000-8000-0000000048d9', '00000000-0000-4000-8000-0000000048c1', '00000000-0000-4000-8000-0000000048b1', 'nice'),
  ('00000000-0000-4000-8000-0000000048d9', '00000000-0000-4000-8000-0000000048c1', '00000000-0000-4000-8000-0000000048b1', 'really'),
  ('00000000-0000-4000-8000-0000000048d9', '00000000-0000-4000-8000-0000000048c1', '00000000-0000-4000-8000-0000000048c1', 'thanks');
select is((select count(*)::int from public.club_activity where kind = 'mood_comment'), 1,
  'commenting on someone''s mood shows once per person (not for the mood''s owner)');
select is((select target_id from public.club_activity where kind = 'mood_comment'),
  '00000000-0000-4000-8000-0000000048c1'::uuid, 'it points at the mood''s owner');
delete from public.mood_replies where body = 'nice';
select is((select count(*)::int from public.club_activity where kind = 'mood_comment'), 1,
  'deleting one of two comments keeps it');
delete from public.mood_replies where body = 'really';
select is((select count(*)::int from public.club_activity where kind = 'mood_comment'), 0,
  'deleting the last comment removes it');

insert into public.mood_comment_likes (week_id, author_id, user_id, emoji) values
  ('00000000-0000-4000-8000-0000000048d9', '00000000-0000-4000-8000-0000000048c1', '00000000-0000-4000-8000-0000000048b1', '😂');
select is((select emoji from public.club_activity where kind = 'mood_reaction'), '😂',
  'reacting to someone''s mood shows with the emoji');
update public.mood_comment_likes set emoji = '🔥' where user_id = '00000000-0000-4000-8000-0000000048b1';
select is((select string_agg(emoji, ',') from public.club_activity where kind = 'mood_reaction'), '🔥',
  'changing the reaction replaces it');
delete from public.mood_comment_likes where user_id = '00000000-0000-4000-8000-0000000048b1';
select is((select count(*)::int from public.club_activity where kind = 'mood_reaction'), 0,
  'removing the reaction removes it');

-- ---------------------------------------------------------------- chat wallpaper / photo
insert into public.chat_channels (id, club_id, slug, name, kind) values
  ('00000000-0000-4000-8000-0000000048c9', '00000000-0000-4000-8000-0000000048f1', 'oma-general', 'General', 'public');
insert into storage.objects (bucket_id, name, owner) values
  ('avatars', '00000000-0000-4000-8000-0000000048b1/wall.jpg', '00000000-0000-4000-8000-0000000048b1');
select pg_temp.login('00000000-0000-4000-8000-0000000048b1');
select public.set_channel_wallpaper('00000000-0000-4000-8000-0000000048c9', '00000000-0000-4000-8000-0000000048b1/wall.jpg');
select public.set_channel_wallpaper('00000000-0000-4000-8000-0000000048c9', '00000000-0000-4000-8000-0000000048b1/wall.jpg');
select public.set_channel_photo('00000000-0000-4000-8000-0000000048c9', '00000000-0000-4000-8000-0000000048b1/wall.jpg');
select public.set_channel_wallpaper('00000000-0000-4000-8000-0000000048c9', null);
reset role;
select is((select string_agg(body, ' | ' order by created_at, body) from public.chat_messages
            where channel_id = '00000000-0000-4000-8000-0000000048c9' and kind = 'system'),
  'Oskaras changed the chat photo | Oskaras changed the chat wallpaper | Oskaras removed the chat wallpaper',
  'changes are posted in the chat (setting the same wallpaper again isn''t)');
select is((select count(*)::int from public.notification_deliveries d
             join public.chat_messages m on m.id = d.chat_message_id
            where m.channel_id = '00000000-0000-4000-8000-0000000048c9'), 0, 'and send no push');

select * from finish();
rollback;
