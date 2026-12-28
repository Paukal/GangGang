-- pgTAP: replying to chat messages, and replies + likes on profile photo comments.
begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(17);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000031a1', 'a@reply.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000031b1', 'b@reply.test', '{"given_name":"Bob"}'),
  ('00000000-0000-4000-8000-0000000031c1', 'c@reply.test', '{"given_name":"Cid"}'),
  ('00000000-0000-4000-8000-0000000031e1', 'e@reply.test', '{"given_name":"Eve"}');
insert into public.clubs (id, name) values
  ('00000000-0000-4000-8000-0000000031f1', 'Reply Club'),
  ('00000000-0000-4000-8000-0000000031f9', 'Other Club');
insert into public.club_settings (club_id) values
  ('00000000-0000-4000-8000-0000000031f1'), ('00000000-0000-4000-8000-0000000031f9');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000031f1', '00000000-0000-4000-8000-0000000031a1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000031f1', '00000000-0000-4000-8000-0000000031b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000031f1', '00000000-0000-4000-8000-0000000031c1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000031f9', '00000000-0000-4000-8000-0000000031e1', 'admin', 'active');
update public.profiles set avatar_path = '00000000-0000-4000-8000-0000000031a1/one.webp'
 where id = '00000000-0000-4000-8000-0000000031a1';

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.ch(p_club uuid, p_slug text) returns uuid language sql security definer as $$
  select id from public.chat_channels where club_id = p_club and slug = p_slug
$$;
grant execute on function pg_temp.ch(uuid, text) to authenticated;
create function pg_temp.msg(p_body text) returns uuid language sql security definer as $$
  select id from public.chat_messages where body = p_body
$$;
grant execute on function pg_temp.msg(text) to authenticated;
create function pg_temp.comment(p_body text) returns uuid language sql security definer as $$
  select id from public.profile_photo_comments where body = p_body
$$;
grant execute on function pg_temp.comment(text) to authenticated;

-- Ann has push on and General muted; she asks, Bob replies to her.
select pg_temp.login('00000000-0000-4000-8000-0000000031a1');
select public.save_push_subscription('https://push.example/a31', 'BPkey', 'authkey', 'Test UA');
select public.set_channel_muted(pg_temp.ch('00000000-0000-4000-8000-0000000031f1', 'general'), true);
select pg_temp.login('00000000-0000-4000-8000-0000000031c1');
select public.save_push_subscription('https://push.example/c31', 'BPkey', 'authkey', 'Test UA');
select pg_temp.login('00000000-0000-4000-8000-0000000031a1');
select public.send_message(pg_temp.ch('00000000-0000-4000-8000-0000000031f1', 'general'), 'Friday at 19?');

select pg_temp.login('00000000-0000-4000-8000-0000000031b1');
select lives_ok($$ select public.send_message(pg_temp.ch('00000000-0000-4000-8000-0000000031f1', 'general'),
  'Works for me', null, '[]', '{}', false, pg_temp.msg('Friday at 19?')) $$, 'reply to a message');
reset role;
select is((select reply_to from public.chat_messages where body = 'Works for me'), pg_temp.msg('Friday at 19?'),
  'the reply points at the message');
select is((select title from public.notifications
            where user_id = '00000000-0000-4000-8000-0000000031a1' and category = 'mention'),
  'Bob replied to you in General', 'the person replied to is told, even in a muted chat');
select is((select count(*)::int from public.notification_deliveries d
            join public.chat_messages m on m.id = d.chat_message_id
           where m.body = 'Works for me' and d.user_id = '00000000-0000-4000-8000-0000000031a1'), 0,
  'no second, ordinary message push for them');
select is((select count(*)::int from public.notification_deliveries d
            join public.chat_messages m on m.id = d.chat_message_id
           where m.body = 'Works for me' and d.user_id = '00000000-0000-4000-8000-0000000031c1'), 1,
  'others get the ordinary message push');

select pg_temp.login('00000000-0000-4000-8000-0000000031b1');
select throws_ok($$ select public.send_message(pg_temp.ch('00000000-0000-4000-8000-0000000031f1', 'weekly'),
  'Wrong chat', null, '[]', '{}', false, pg_temp.msg('Friday at 19?')) $$, 'P0001', null,
  'a reply must be in the same chat');
select public.send_message(pg_temp.ch('00000000-0000-4000-8000-0000000031f1', 'general'),
  'Self reply', null, '[]', '{}', false, pg_temp.msg('Works for me'));
reset role;
select is((select count(*)::int from public.notifications where user_id = '00000000-0000-4000-8000-0000000031b1' and category = 'mention'), 0,
  'replying to yourself tells nobody');

-- Deleting the original keeps the reply (it just loses its quote).
delete from public.chat_messages where body = 'Friday at 19?';
select is((select reply_to from public.chat_messages where body = 'Works for me'), null::uuid,
  'deleting the original keeps the reply');

-- Photo comments: Bob comments on Ann's photo, Cid replies to it, Ann replies to Cid's reply.
select pg_temp.login('00000000-0000-4000-8000-0000000031b1');
select public.add_photo_comment('00000000-0000-4000-8000-0000000031a1', 'Great photo');
select pg_temp.login('00000000-0000-4000-8000-0000000031c1');
select lives_ok($$ select public.add_photo_comment('00000000-0000-4000-8000-0000000031a1', 'Agreed',
  pg_temp.comment('Great photo')) $$, 'reply to a comment');
select pg_temp.login('00000000-0000-4000-8000-0000000031a1');
select public.add_photo_comment('00000000-0000-4000-8000-0000000031a1', 'Thanks Cid', pg_temp.comment('Agreed'));
reset role;
select is((select reply_to from public.profile_photo_comments where body = 'Thanks Cid'), pg_temp.comment('Great photo'),
  'a reply to a reply joins the same thread');
select is((select title from public.notifications where user_id = '00000000-0000-4000-8000-0000000031c1' and category = 'photo'),
  'Ann replied to your comment', 'the person replied to is told');
select is((select count(*)::int from public.notifications
            where user_id = '00000000-0000-4000-8000-0000000031a1' and title = 'Cid commented on your profile photo'), 1,
  'the photo owner hears about replies on their photo');

-- Likes on comments.
select pg_temp.login('00000000-0000-4000-8000-0000000031a1');
select is(public.set_photo_comment_like(pg_temp.comment('Great photo'), true), 1, 'like a comment');
select is(public.set_photo_comment_like(pg_temp.comment('Great photo'), true), 1, 'liking twice counts once');
select throws_ok($$ select public.set_photo_comment_like(pg_temp.comment('Thanks Cid'), true) $$, 'P0001', null,
  'not your own comment');
reset role;
select is((select count(*)::int from public.notifications
            where user_id = '00000000-0000-4000-8000-0000000031b1' and title = 'Ann liked your comment'), 1,
  'the comment''s author is told once');
select pg_temp.login('00000000-0000-4000-8000-0000000031e1');
select throws_ok($$ select public.set_photo_comment_like(pg_temp.comment('Great photo'), true) $$, '42501', null,
  'other clubs can''t like it');

select * from finish();
rollback;
