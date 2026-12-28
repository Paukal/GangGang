-- pgTAP: hidden (view-once) photos, presents, and editing someone else's message for 2 points (was 5 in 8.6).
begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(31);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000053a1', 'a@hidden.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000053b1', 'b@hidden.test', '{"given_name":"Bob"}'),
  ('00000000-0000-4000-8000-0000000053c1', 'c@hidden.test', '{"given_name":"Cat"}');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-0000000053f1', 'Hidden Club');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-0000000053f1');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000053f1', '00000000-0000-4000-8000-0000000053a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000053f1', '00000000-0000-4000-8000-0000000053b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000053f1', '00000000-0000-4000-8000-0000000053c1', 'member', 'active');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.general() returns uuid language sql as $$
  select id from public.chat_channels where club_id = '00000000-0000-4000-8000-0000000053f1' and slug = 'general'
$$;
grant execute on function pg_temp.general() to authenticated;
create function pg_temp.path(p_file text) returns text language sql as $$
  select '00000000-0000-4000-8000-0000000053f1/' || pg_temp.general()
         || '/00000000-0000-4000-8000-0000000053b1/' || p_file
$$;
grant execute on function pg_temp.path(text) to authenticated;
create temp table t (k text primary key, id uuid);
grant all on t to authenticated;

-- Bob uploads two photos.
select pg_temp.login('00000000-0000-4000-8000-0000000053b1');
insert into storage.objects (bucket_id, name, owner_id) values
  ('chat-photos', pg_temp.path('h1.webp'), '00000000-0000-4000-8000-0000000053b1'),
  ('chat-photos', pg_temp.path('g1.webp'), '00000000-0000-4000-8000-0000000053b1');

-- ------------------------------------------------------------------ hidden photos
select throws_ok($$ select public.send_message(pg_temp.general(), 'caption', null,
                     jsonb_build_array(jsonb_build_object('path', pg_temp.path('h1.webp'), 'w', 10, 'h', 10)),
                     '{}', false, null, null, true, false) $$,
  'P0001', 'A disappearing surprise can''t have text', 'a hidden photo has no text');
insert into t select 'hidden', (public.send_message(pg_temp.general(), '', null,
  jsonb_build_array(jsonb_build_object('path', pg_temp.path('h1.webp'), 'w', 10, 'h', 10)),
  '{}', false, null, null, true, false)).id;
select ok((select view_once and expires_at > now() + interval '6 days' from public.chat_messages
            where id = (select id from t where k = 'hidden')), 'sent hidden, gone in a week if unopened');
reset role;
select is((select public.message_preview(m) from public.chat_messages m where id = (select id from t where k = 'hidden')),
  '🎁 Surprise', 'previews make it look like a surprise');
select pg_temp.login('00000000-0000-4000-8000-0000000053b1');
select is((select count(*)::int from storage.objects where name = pg_temp.path('h1.webp')), 1,
  'the sender can still load it');
select throws_ok($$ select public.open_hidden_photo((select id from t where k = 'hidden')) $$,
  'P0001', 'You sent this photo', 'the sender can''t open it');

select pg_temp.login('00000000-0000-4000-8000-0000000053a1');
select is((select count(*)::int from storage.objects where name = pg_temp.path('h1.webp')), 0,
  'others can''t load it before opening');
select is(public.open_hidden_photo((select id from t where k = 'hidden')) -> 0 ->> 'path', pg_temp.path('h1.webp'),
  'opening returns the photo');
select is((select count(*)::int from storage.objects where name = pg_temp.path('h1.webp')), 1,
  'and then it can be loaded');
select throws_ok($$ select public.open_hidden_photo((select id from t where k = 'hidden')) $$,
  'P0001', 'You already opened this photo', 'only once');
select ok((select expires_at > now() + interval '1 day' from public.chat_messages
            where id = (select id from t where k = 'hidden')), 'not everyone has opened it yet');

select pg_temp.login('00000000-0000-4000-8000-0000000053c1');
select lives_ok($$ select public.open_hidden_photo((select id from t where k = 'hidden')) $$, 'Cat opens it');
select ok((select expires_at <= now() + interval '1 minute'
                  and opened_by @> array['00000000-0000-4000-8000-0000000053a1',
                                         '00000000-0000-4000-8000-0000000053c1']::uuid[]
             from public.chat_messages where id = (select id from t where k = 'hidden')),
  'everyone opened it: gone in a minute');

-- ------------------------------------------------------------------ presents
select pg_temp.login('00000000-0000-4000-8000-0000000053b1');
insert into t select 'gift', (public.send_message(pg_temp.general(), '', null,
  jsonb_build_array(jsonb_build_object('path', pg_temp.path('g1.webp'), 'w', 10, 'h', 10)),
  '{}', false, null, null, false, true)).id;
reset role;
select is((select public.message_preview(m) from public.chat_messages m where id = (select id from t where k = 'gift')),
  '🎁 Surprise', 'a surprise');
select pg_temp.login('00000000-0000-4000-8000-0000000053b1');
select lives_ok($$ select public.set_message_gift((select id from t where k = 'gift'), false) $$,
  'the sender can unwrap their own photo');
select pg_temp.login('00000000-0000-4000-8000-0000000053c1');
select throws_ok($$ select public.set_message_gift((select id from t where k = 'gift'), true) $$,
  '42501', 'You can only wrap your own photos', 'others can''t');
select pg_temp.login('00000000-0000-4000-8000-0000000053a1');
select lives_ok($$ select public.set_message_gift((select id from t where k = 'gift'), true) $$,
  'an admin can wrap or unwrap any photo');

-- ------------------------------------------------------------------ editing others' messages
select pg_temp.login('00000000-0000-4000-8000-0000000053b1');
insert into t select 'text', (public.send_message(pg_temp.general(), 'I love pineapple pizza')).id;
select pg_temp.login('00000000-0000-4000-8000-0000000053a1');
select throws_ok($$ select public.edit_message((select id from t where k = 'text'), 'I hate pineapple pizza') $$,
  'P0001', 'Editing someone''s message costs 2 points. You have 0.', 'needs 2 points');

reset role;
insert into public.points_ledger (club_id, user_id, kind, delta, points, source, reason)
values ('00000000-0000-4000-8000-0000000053f1', '00000000-0000-4000-8000-0000000053a1', 'attended', 1, 10, 'admin', 'test');
select pg_temp.login('00000000-0000-4000-8000-0000000053a1');
select is((public.edit_message((select id from t where k = 'text'), 'I hate pineapple pizza')).body,
  'I hate pineapple pizza', 'edited');
reset role;
select is((select points from public.club_scores_internal('00000000-0000-4000-8000-0000000053f1')
            where user_id = '00000000-0000-4000-8000-0000000053a1'), 8, 'it cost 2 points');
select pg_temp.login('00000000-0000-4000-8000-0000000053a1');
select throws_ok($$ select public.edit_message((select id from t where k = 'text'), 'Pizza is fine') $$,
  'P0001', 'You''ve used today''s edit. You get a new one at midnight.', 'once a day');

select pg_temp.login('00000000-0000-4000-8000-0000000053c1');
select is((select editor_id from public.chat_message_edits where message_id = (select id from t where k = 'text')),
  '00000000-0000-4000-8000-0000000053a1'::uuid, 'others see who edited it');
select pg_temp.login('00000000-0000-4000-8000-0000000053b1');
select ok((select edited_at is null from public.chat_messages where id = (select id from t where k = 'text'))
          and not exists (select 1 from public.chat_message_edits where message_id = (select id from t where k = 'text')),
  'the author sees no sign of it');
reset role;
select is((select count(*)::int from public.notifications where user_id = '00000000-0000-4000-8000-0000000053b1'
            and title ilike '%edited%'), 0, 'and isn''t told');
update public.points_ledger set created_at = now() - interval '1 day'
 where user_id = '00000000-0000-4000-8000-0000000053a1' and kind = 'edit';
select pg_temp.login('00000000-0000-4000-8000-0000000053a1');
select lives_ok($$ select public.edit_message((select id from t where k = 'text'), 'Pizza is fine') $$,
  'a new edit the next day');

reset role;
update public.chat_messages set created_at = now() - interval '25 hours' where id = (select id from t where k = 'text');
update public.points_ledger set created_at = now() - interval '2 days'
 where user_id = '00000000-0000-4000-8000-0000000053a1' and kind = 'edit';
insert into public.points_ledger (club_id, user_id, kind, delta, points, source, reason)
values ('00000000-0000-4000-8000-0000000053f1', '00000000-0000-4000-8000-0000000053a1', 'attended', 1, 10, 'admin', 'test');
select pg_temp.login('00000000-0000-4000-8000-0000000053a1');
select throws_ok($$ select public.edit_message((select id from t where k = 'text'), 'Old news') $$,
  'P0001', 'You can only edit messages from the last 24 hours', 'only messages from the last 24 hours');

select pg_temp.login('00000000-0000-4000-8000-0000000053b1');
select ok((public.edit_message((select id from t where k = 'text'), 'Back to mine')).edited_at is not null,
  'editing your own is free and shows "edited"');

-- Admins see edits by others even on their own messages.
select pg_temp.login('00000000-0000-4000-8000-0000000053a1');
insert into t select 'admin-text', (public.send_message(pg_temp.general(), 'Meet at 8')).id;
reset role;
insert into public.points_ledger (club_id, user_id, kind, delta, points, source, reason)
values ('00000000-0000-4000-8000-0000000053f1', '00000000-0000-4000-8000-0000000053c1', 'attended', 1, 10, 'admin', 'test');
select pg_temp.login('00000000-0000-4000-8000-0000000053c1');
select public.edit_message((select id from t where k = 'admin-text'), 'Meet at 9');
select pg_temp.login('00000000-0000-4000-8000-0000000053a1');
select is((select editor_id from public.chat_message_edits where message_id = (select id from t where k = 'admin-text')),
  '00000000-0000-4000-8000-0000000053c1'::uuid, 'admins see edits of their own messages');

-- ------------------------------------------------------------------ admin: photos always as presents
select pg_temp.login('00000000-0000-4000-8000-0000000053c1');
select throws_ok($$ select public.set_member_gift_photos('00000000-0000-4000-8000-0000000053f1',
                     '00000000-0000-4000-8000-0000000053c1', true) $$,
  '42501', 'Only admins can change this', 'members can''t switch it on');
select pg_temp.login('00000000-0000-4000-8000-0000000053a1');
select public.set_member_gift_photos('00000000-0000-4000-8000-0000000053f1',
  '00000000-0000-4000-8000-0000000053b1', true);
select pg_temp.login('00000000-0000-4000-8000-0000000053b1');
select is((select count(*)::int from public.gift_photo_members), 0, 'the member can''t see it is on');
insert into storage.objects (bucket_id, name, owner_id) values
  ('chat-photos', pg_temp.path('auto.webp'), '00000000-0000-4000-8000-0000000053b1');
select ok((public.send_message(pg_temp.general(), '', null,
            jsonb_build_array(jsonb_build_object('path', pg_temp.path('auto.webp'), 'w', 10, 'h', 10)))).gift,
  'their channel photos arrive as surprises');
insert into t values ('dm', (public.open_direct_chat('00000000-0000-4000-8000-0000000053f1',
                                                    '00000000-0000-4000-8000-0000000053c1')).id);
insert into storage.objects (bucket_id, name, owner_id) values
  ('chat-photos', '00000000-0000-4000-8000-0000000053f1/' || (select id from t where k = 'dm')
                  || '/00000000-0000-4000-8000-0000000053b1/dm.webp', '00000000-0000-4000-8000-0000000053b1');
select ok(not (public.send_message((select id from t where k = 'dm'), '', null,
            jsonb_build_array(jsonb_build_object('path', '00000000-0000-4000-8000-0000000053f1/'
              || (select id from t where k = 'dm') || '/00000000-0000-4000-8000-0000000053b1/dm.webp',
              'w', 10, 'h', 10)))).gift,
  'but not in private chats');

select * from finish();
rollback;
