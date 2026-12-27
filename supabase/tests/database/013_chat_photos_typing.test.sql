-- pgTAP: chat photos (storage rules, send_message with photos, previews) and the
-- typing-topic permission.
begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(17);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000013a1', 'a@photo.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000013b1', 'b@photo.test', '{"given_name":"Bob"}'),
  ('00000000-0000-4000-8000-0000000013e1', 'e@photo.test', '{"given_name":"Eve"}');
insert into public.clubs (id, name) values
  ('00000000-0000-4000-8000-0000000013f1', 'Photo Club'),
  ('00000000-0000-4000-8000-0000000013f9', 'Other Club');
insert into public.club_settings (club_id) values
  ('00000000-0000-4000-8000-0000000013f1'), ('00000000-0000-4000-8000-0000000013f9');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000013f1', '00000000-0000-4000-8000-0000000013a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000013f1', '00000000-0000-4000-8000-0000000013b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000013f9', '00000000-0000-4000-8000-0000000013e1', 'admin', 'active');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.general() returns uuid language sql as $$
  select id from public.chat_channels where club_id = '00000000-0000-4000-8000-0000000013f1' and slug = 'general'
$$;
grant execute on function pg_temp.general() to authenticated;
create function pg_temp.path(p_user text, p_file text) returns text language sql as $$
  select '00000000-0000-4000-8000-0000000013f1/' || pg_temp.general() || '/' || p_user || '/' || p_file
$$;
grant execute on function pg_temp.path(text, text) to authenticated;

-- ---------------------------------------------------------------- storage rules
select pg_temp.login('00000000-0000-4000-8000-0000000013b1');
select lives_ok($$ insert into storage.objects (bucket_id, name, owner_id)
                   values ('chat-photos', pg_temp.path('00000000-0000-4000-8000-0000000013b1', 'p1.webp'),
                           '00000000-0000-4000-8000-0000000013b1') $$,
  'members upload into their own folder');
select lives_ok($$ insert into storage.objects (bucket_id, name, owner_id)
                   values ('chat-photos', pg_temp.path('00000000-0000-4000-8000-0000000013b1', 'p2.webp'),
                           '00000000-0000-4000-8000-0000000013b1') $$,
  'a second photo');
select throws_ok($$ insert into storage.objects (bucket_id, name, owner_id)
                    values ('chat-photos', pg_temp.path('00000000-0000-4000-8000-0000000013a1', 'x.webp'),
                            '00000000-0000-4000-8000-0000000013b1') $$,
  '42501', null, 'not into someone else''s folder');

select pg_temp.login('00000000-0000-4000-8000-0000000013a1');
select is((select count(*)::int from storage.objects where bucket_id = 'chat-photos'), 0,
  'members cannot read unattached uploads');

select pg_temp.login('00000000-0000-4000-8000-0000000013e1');
select is((select count(*)::int from storage.objects where bucket_id = 'chat-photos'), 0,
  'other clubs cannot see them');
select throws_ok($$ insert into storage.objects (bucket_id, name, owner_id)
                    values ('chat-photos', pg_temp.path('00000000-0000-4000-8000-0000000013e1', 'x.webp'),
                            '00000000-0000-4000-8000-0000000013e1') $$,
  '42501', null, 'other clubs cannot upload into the club');

-- ---------------------------------------------------------------- sending
select pg_temp.login('00000000-0000-4000-8000-0000000013b1');
select lives_ok($$ select public.send_message(pg_temp.general(), '', null, jsonb_build_array(
    jsonb_build_object('path', pg_temp.path('00000000-0000-4000-8000-0000000013b1', 'p1.webp'), 'w', 1600, 'h', 1200),
    jsonb_build_object('path', pg_temp.path('00000000-0000-4000-8000-0000000013b1', 'p2.webp'), 'w', 900, 'h', 1600))) $$,
  'photos without text are a message');
select throws_ok($$ select public.send_message(pg_temp.general(), 'x', null, jsonb_build_array(
                      jsonb_build_object('path', pg_temp.path('00000000-0000-4000-8000-0000000013b1', 'p1.webp')),
                      jsonb_build_object('path', pg_temp.path('00000000-0000-4000-8000-0000000013b1', 'p1.webp')),
                      jsonb_build_object('path', pg_temp.path('00000000-0000-4000-8000-0000000013b1', 'p2.webp')))) $$,
  'P0001', 'Up to 2 photos or videos per message', 'at most 2 photos');
select throws_ok($$ select public.send_message(pg_temp.general(), 'x', null, jsonb_build_array(
                      jsonb_build_object('path', pg_temp.path('00000000-0000-4000-8000-0000000013b1', 'missing.webp')))) $$,
  'P0001', 'Photo not found', 'photos must exist');
select throws_ok($$ select public.send_message(pg_temp.general(), 'x', null, jsonb_build_array(
                      jsonb_build_object('path', pg_temp.path('00000000-0000-4000-8000-0000000013a1', 'p1.webp')))) $$,
  'P0001', 'Photo not found', 'only your own uploads');
select throws_ok($$ select public.send_message(pg_temp.general(), '   ') $$, 'P0001', 'Message is empty',
  'no text and no photos is refused');

reset role;
select is((select photos -> 1 ->> 'h' from public.chat_messages where jsonb_array_length(photos) = 2), '1600',
  'photo sizes are stored for layout');
select is(public.message_preview((select m from public.chat_messages m where jsonb_array_length(photos) = 2)),
  '📷 2 photos', 'push and preview text for photos');

select pg_temp.login('00000000-0000-4000-8000-0000000013a1');
select is((select count(*)::int from storage.objects where bucket_id = 'chat-photos'), 2,
  'club members can see photos attached to visible messages');

-- Caption can be cleared on a photo message but not on a text message.
select pg_temp.login('00000000-0000-4000-8000-0000000013b1');
select lives_ok($$ select public.edit_message((select id from public.chat_messages where jsonb_array_length(photos) = 2), '') $$,
  'photo captions can be cleared');

-- ---------------------------------------------------------------- typing topics
select ok(public.can_use_typing_topic('typing:' || pg_temp.general()), 'members may use the channel''s typing topic');
select pg_temp.login('00000000-0000-4000-8000-0000000013e1');
select ok(not public.can_use_typing_topic('typing:' || (select id from public.chat_channels
                                                         where club_id = '00000000-0000-4000-8000-0000000013f1'
                                                           and slug = 'general')),
  'other clubs may not');

select * from finish();
rollback;
