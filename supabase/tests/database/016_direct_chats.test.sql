-- pgTAP: private 1-to-1 chats: only the two people (not admins), one chat per pair,
-- can't be changed, no polls, push titled with the sender, messages gone after 24 h.
begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(19);

-- A admin, B and C members, P paused. E in another club.
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000016a1', 'a@dm.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000016b1', 'b@dm.test', '{"given_name":"Bob"}'),
  ('00000000-0000-4000-8000-0000000016c1', 'c@dm.test', '{"given_name":"Cid"}'),
  ('00000000-0000-4000-8000-0000000016d1', 'p@dm.test', '{"given_name":"Pat"}'),
  ('00000000-0000-4000-8000-0000000016e1', 'e@dm.test', '{"given_name":"Eve"}');
insert into public.clubs (id, name) values
  ('00000000-0000-4000-8000-0000000016f1', 'DM Club'),
  ('00000000-0000-4000-8000-0000000016f9', 'Other Club');
insert into public.club_settings (club_id) values
  ('00000000-0000-4000-8000-0000000016f1'), ('00000000-0000-4000-8000-0000000016f9');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000016f1', '00000000-0000-4000-8000-0000000016a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000016f1', '00000000-0000-4000-8000-0000000016b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000016f1', '00000000-0000-4000-8000-0000000016c1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000016f1', '00000000-0000-4000-8000-0000000016d1', 'member', 'paused'),
  ('00000000-0000-4000-8000-0000000016f9', '00000000-0000-4000-8000-0000000016e1', 'admin', 'active');
insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values
  ('00000000-0000-4000-8000-0000000016c1', 'https://push.example/c16', 'k', 'a');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create temp table dm (id uuid);
grant all on dm to authenticated;

-- B opens a chat with C; C opening it again gets the same one.
select pg_temp.login('00000000-0000-4000-8000-0000000016b1');
insert into dm select id from public.open_direct_chat('00000000-0000-4000-8000-0000000016f1', '00000000-0000-4000-8000-0000000016c1');
select is((select kind from public.chat_channels where id = (select id from dm)), 'direct', 'B starts a private chat with C');
select lives_ok($$ select public.send_message((select id from dm), 'Just between us') $$, 'and writes in it');
select pg_temp.login('00000000-0000-4000-8000-0000000016c1');
select is((select id from public.open_direct_chat('00000000-0000-4000-8000-0000000016f1', '00000000-0000-4000-8000-0000000016b1')),
  (select id from dm), 'one chat per pair');
select is((select count(*)::int from public.chat_messages where body = 'Just between us'), 1, 'C reads it');
select is((select (x ->> 'peer_id')::uuid from jsonb_array_elements(public.chat_overview('00000000-0000-4000-8000-0000000016f1')) x
           where (x ->> 'id')::uuid = (select id from dm)),
  '00000000-0000-4000-8000-0000000016b1'::uuid, 'the chat list names the other person');
-- C reacts to B's message: B's chat list says so.
select public.set_reaction((select id from public.chat_messages where body = 'Just between us'), '😂');
select pg_temp.login('00000000-0000-4000-8000-0000000016b1');
select is((select x -> 'last_reaction' ->> 'emoji' from jsonb_array_elements(public.chat_overview('00000000-0000-4000-8000-0000000016f1')) x
           where (x ->> 'id')::uuid = (select id from dm)), '😂', 'the chat list shows the latest reaction');
select is((select (x -> 'last_reaction' ->> 'on_mine')::boolean from jsonb_array_elements(public.chat_overview('00000000-0000-4000-8000-0000000016f1')) x
           where (x ->> 'id')::uuid = (select id from dm)), true, 'and that it was on your message');
select pg_temp.login('00000000-0000-4000-8000-0000000016c1');

-- Nobody else, not even the admin.
select pg_temp.login('00000000-0000-4000-8000-0000000016a1');
select is((select count(*)::int from public.chat_messages where body = 'Just between us'), 0, 'admins can''t read it');
select is((select count(*)::int from public.chat_channels where id = (select id from dm)), 0, 'or see the chat');
select throws_ok($$ select public.send_message((select id from dm), 'hi') $$, '42501', null, 'or post');
select throws_ok($$ select public.set_channel_access((select id from dm), null) $$, '42501', null, 'or open it to everyone');
select pg_temp.login('00000000-0000-4000-8000-0000000016e1');
select throws_ok($$ select public.open_direct_chat('00000000-0000-4000-8000-0000000016f1', '00000000-0000-4000-8000-0000000016b1') $$,
  '42501', null, 'other clubs can''t start chats here');

-- Rules
select pg_temp.login('00000000-0000-4000-8000-0000000016d1');
select throws_ok($$ select public.open_direct_chat('00000000-0000-4000-8000-0000000016f1', '00000000-0000-4000-8000-0000000016b1') $$,
  '42501', null, 'paused members can''t start chats');
select pg_temp.login('00000000-0000-4000-8000-0000000016b1');
select throws_ok($$ select public.open_direct_chat('00000000-0000-4000-8000-0000000016f1', '00000000-0000-4000-8000-0000000016b1') $$,
  'P0001', null, 'not with yourself');
select throws_ok($$ select public.create_poll('00000000-0000-4000-8000-0000000016f1', gen_random_uuid(), (select id from dm), null, 'Q?', array['a','b']) $$,
  'P0001', null, 'no polls in private chats');

reset role;
select is((select title from public.notification_deliveries d join public.chat_messages m on m.id = d.chat_message_id
           where m.body = 'Just between us' and d.user_id = '00000000-0000-4000-8000-0000000016c1'), 'Bob wrote you',
  'the push says the sender wrote you');

-- 24 hours
update public.chat_messages set created_at = now() - interval '25 hours' where body = 'Just between us';
insert into public.chat_messages (channel_id, club_id, sender_id, kind, body)
select id, '00000000-0000-4000-8000-0000000016f1', '00000000-0000-4000-8000-0000000016b1', 'user', 'Fresh' from dm;
insert into public.chat_messages (channel_id, club_id, sender_id, kind, body, created_at)
select id, club_id, '00000000-0000-4000-8000-0000000016b1', 'user', 'Old channel message', now() - interval '3 days'
  from public.chat_channels where club_id = '00000000-0000-4000-8000-0000000016f1' and slug = 'general';
select is(public.expire_direct_messages(), 1, 'messages older than 24 hours are deleted');
select is((select array_agg(body) from public.chat_messages where channel_id = (select id from dm)), array['Fresh'],
  'newer ones stay');
select is((select count(*)::int from public.chat_messages where body = 'Old channel message'), 1,
  'channel messages are kept');

select * from finish();
rollback;
