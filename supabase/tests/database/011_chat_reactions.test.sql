-- pgTAP: chat reactions: one per person, replace/clear, validation, permissions and
-- the author's notification.
begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(19);

-- Club: A admin, B and C members. E in another club.
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000011a1', 'a@react.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000011b1', 'b@react.test', '{"given_name":"Bob"}'),
  ('00000000-0000-4000-8000-0000000011c1', 'c@react.test', '{"given_name":"Cid"}'),
  ('00000000-0000-4000-8000-0000000011e1', 'e@react.test', '{"given_name":"Eve"}');
insert into public.clubs (id, name) values
  ('00000000-0000-4000-8000-0000000011f1', 'React Club'),
  ('00000000-0000-4000-8000-0000000011f9', 'Other Club');
insert into public.club_settings (club_id) values
  ('00000000-0000-4000-8000-0000000011f1'), ('00000000-0000-4000-8000-0000000011f9');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000011f1', '00000000-0000-4000-8000-0000000011a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000011f1', '00000000-0000-4000-8000-0000000011b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000011f1', '00000000-0000-4000-8000-0000000011c1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000011f9', '00000000-0000-4000-8000-0000000011e1', 'admin', 'active');
update public.profiles set first_name = 'Cid' where id = '00000000-0000-4000-8000-0000000011c1';

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.general() returns uuid language sql as $$
  select id from public.chat_channels where club_id = '00000000-0000-4000-8000-0000000011f1' and slug = 'general'
$$;
grant execute on function pg_temp.general() to authenticated;

-- B posts a message; keep its id.
select pg_temp.login('00000000-0000-4000-8000-0000000011b1');
create temp table msg on commit drop as
  select (public.send_message(pg_temp.general(), 'Pizza tonight?')).id as id;
grant select on msg to authenticated;
reset role;

-- ---------------------------------------------------------------- reacting
select pg_temp.login('00000000-0000-4000-8000-0000000011c1');
select lives_ok($$ select public.set_reaction((select id from msg), '👍') $$, 'a member reacts');
select lives_ok($$ select public.set_reaction((select id from msg), '😂') $$, 'picking another emoji');
select is((select count(*)::int from public.chat_reactions where message_id = (select id from msg)), 1,
  'one reaction per person per message');
select is((select emoji from public.chat_reactions where message_id = (select id from msg)), '😂',
  'the new emoji replaces the old one');
select lives_ok($$ select public.set_reaction((select id from msg), '👨‍👩‍👧‍👦') $$, 'multi-part emoji are fine');
select lives_ok($$ select public.set_reaction((select id from msg), null) $$, 'removing a reaction');
select is((select emoji from public.chat_reactions where message_id = (select id from msg)), null,
  'removed reactions keep the row with no emoji');
select throws_ok($$ select public.set_reaction((select id from msg), 'lol') $$, 'P0001', 'Not an emoji',
  'text is refused');
select throws_ok($$ select public.set_reaction((select id from msg), '<b>') $$, 'P0001', 'Not an emoji',
  'markup is refused');
select throws_ok($$ insert into public.chat_reactions (message_id, user_id, channel_id, club_id, emoji)
                    values ((select id from msg), '00000000-0000-4000-8000-0000000011c1', pg_temp.general(),
                            '00000000-0000-4000-8000-0000000011f1', '🔥') $$,
  '42501', null, 'reactions cannot be written directly');

-- ---------------------------------------------------------------- notification
reset role;
select is((select title from public.notifications
           where user_id = '00000000-0000-4000-8000-0000000011b1' and category = 'reaction'),
  'Cid reacted 👍 to your message in General', 'the author is notified with the first emoji');
select is((select count(*)::int from public.notifications where category = 'reaction'), 1,
  'changing or re-adding a reaction doesn''t notify again');

select pg_temp.login('00000000-0000-4000-8000-0000000011b1');
select public.set_reaction((select id from msg), '❤️');
reset role;
select is((select count(*)::int from public.notifications where category = 'reaction'), 1,
  'reacting to your own message doesn''t notify');

-- Muted authors aren't notified.
select pg_temp.login('00000000-0000-4000-8000-0000000011b1');
select public.set_channel_muted(pg_temp.general(), true);
select pg_temp.login('00000000-0000-4000-8000-0000000011a1');
select public.set_reaction((select id from msg), '🔥');
reset role;
select is((select count(*)::int from public.notifications where category = 'reaction'), 1,
  'authors who muted the channel aren''t notified');

-- Looking at the chat: no notification; after leaving it, notified again.
select pg_temp.login('00000000-0000-4000-8000-0000000011b1');
select public.set_channel_muted(pg_temp.general(), false);
select public.touch_chat_view(pg_temp.general());
select pg_temp.login('00000000-0000-4000-8000-0000000011c1');
select public.set_reaction((select id from msg), null);
reset role;
delete from public.notifications where category = 'reaction';
select pg_temp.login('00000000-0000-4000-8000-0000000011a1');
select public.set_reaction((select id from msg), null);
select public.set_reaction((select id from msg), '😂');
reset role;
select is((select count(*)::int from public.notifications where category = 'reaction'), 0,
  'no reaction notification while the author is looking at the chat');
select pg_temp.login('00000000-0000-4000-8000-0000000011b1');
select public.touch_chat_view(pg_temp.general(), false);
select pg_temp.login('00000000-0000-4000-8000-0000000011c1');
select public.set_reaction((select id from msg), '😮');
reset role;
select is((select count(*)::int from public.notifications where category = 'reaction'), 1,
  'after leaving the chat, reactions notify again');

-- ---------------------------------------------------------------- other clubs, system messages
select pg_temp.login('00000000-0000-4000-8000-0000000011e1');
select throws_ok($$ select public.set_reaction((select id from msg), '👍') $$, 'P0001', 'Message not found',
  'other clubs cannot react');
select is((select count(*)::int from public.chat_reactions), 0, 'other clubs cannot see reactions');

reset role;
select public.post_system_message('00000000-0000-4000-8000-0000000011f1', 'general', 'New event: Picnic', '{}'::jsonb);
select pg_temp.login('00000000-0000-4000-8000-0000000011c1');
select lives_ok($$ select public.set_reaction(
  (select id from public.chat_messages where kind = 'system' and body = 'New event: Picnic'), '🎉') $$,
  'automatic messages can get reactions too');

select * from finish();
rollback;
