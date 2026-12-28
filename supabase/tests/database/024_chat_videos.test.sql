-- pgTAP: short videos in chat (one per message, up to ~5 s, inline preview frame).
begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(9);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000024a1', 'a@video.test', '{"given_name":"Ann"}');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-0000000024f1', 'Video Club');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-0000000024f1');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000024f1', '00000000-0000-4000-8000-0000000024a1', 'admin', 'active');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.general() returns uuid language sql security definer as $$
  select id from public.chat_channels where club_id = '00000000-0000-4000-8000-0000000024f1' and slug = 'general'
$$;
grant execute on function pg_temp.general() to authenticated;
-- A file path in Ann's folder of General.
create function pg_temp.p(p_name text) returns text language sql security definer as $$
  select '00000000-0000-4000-8000-0000000024f1/' || pg_temp.general() || '/00000000-0000-4000-8000-0000000024a1/' || p_name
$$;
grant execute on function pg_temp.p(text) to authenticated;
create function pg_temp.video(p_name text, p_duration numeric, p_poster text default 'data:image/jpeg;base64,AAAA')
returns jsonb language sql as $$
  select jsonb_build_object('kind', 'video', 'path', pg_temp.p(p_name), 'w', 720, 'h', 1280,
                            'duration', p_duration, 'poster', p_poster)
$$;
grant execute on function pg_temp.video(text, numeric, text) to authenticated;

select is((select 'video/mp4' = any(allowed_mime_types) and 'video/webm' = any(allowed_mime_types)
             from storage.buckets where id = 'chat-photos'), true, 'the chat bucket accepts MP4 and WebM clips');

select pg_temp.login('00000000-0000-4000-8000-0000000024a1');
insert into storage.objects (bucket_id, name, owner_id)
select 'chat-photos', pg_temp.p(n), '00000000-0000-4000-8000-0000000024a1'
  from unnest(array['a.mp4', 'b.webm', 'c.webp', 'd.mp4']) n;

select lives_ok($$ select public.send_message(pg_temp.general(), '', null, jsonb_build_array(pg_temp.video('a.mp4', 4.96))) $$,
  'a member sends a short clip');
select is((select photos -> 0 ->> 'kind' || ' ' || (photos -> 0 ->> 'duration') || ' ' || (photos -> 0 ->> 'poster')
             from public.chat_messages where photos @> '[{"kind":"video"}]' limit 1),
  'video 5.0 data:image/jpeg;base64,AAAA', 'kind, duration and preview frame are kept');
reset role;
select is((select public.message_preview(m) from public.chat_messages m where photos @> '[{"kind":"video"}]' limit 1),
  '🎥 Video', 'previews and pushes say "🎥 Video"');
select pg_temp.login('00000000-0000-4000-8000-0000000024a1');
select is((select x -> 'last_message' ->> 'media' from jsonb_array_elements(public.chat_overview('00000000-0000-4000-8000-0000000024f1')) x
            where x ->> 'slug' = 'general'), 'video', 'the chat list knows the last message is a video');
select lives_ok($$ select public.send_message(pg_temp.general(), 'clip + photo', null, jsonb_build_array(
                     pg_temp.video('d.mp4', 3), jsonb_build_object('path', pg_temp.p('c.webp'), 'w', 10, 'h', 10))) $$,
  'a clip and a photo together');
select throws_ok($$ select public.send_message(pg_temp.general(), '', null, jsonb_build_array(
                     pg_temp.video('a.mp4', 3), pg_temp.video('b.webm', 3))) $$,
  'P0001', 'One video per message', 'one video per message');
select throws_ok($$ select public.send_message(pg_temp.general(), '', null, jsonb_build_array(pg_temp.video('b.webm', 12))) $$,
  'P0001', 'Videos can be up to 5 seconds', 'long clips are refused');
select throws_ok($$ select public.send_message(pg_temp.general(), '', null, jsonb_build_array(
                     pg_temp.video('b.webm', 3, 'javascript:alert(1)'))) $$,
  'P0001', 'Videos can be up to 5 seconds', 'the preview frame must be an inline image');

select * from finish();
rollback;
