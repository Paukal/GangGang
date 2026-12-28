-- pgTAP: voice messages (alone, up to 2 minutes, waveform digits) and the "Latest activity"
-- feed (photo changes, photo comments, shared moods only; members of the club only).
begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(16);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000025a1', 'a@act.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000025b1', 'b@act.test', '{"given_name":"Bob"}'),
  ('00000000-0000-4000-8000-0000000025e1', 'e@act.test', '{"given_name":"Eve"}');
insert into public.clubs (id, name) values
  ('00000000-0000-4000-8000-0000000025f1', 'Act Club'), ('00000000-0000-4000-8000-0000000025f9', 'Other Club');
insert into public.club_settings (club_id) values
  ('00000000-0000-4000-8000-0000000025f1'), ('00000000-0000-4000-8000-0000000025f9');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000025f1', '00000000-0000-4000-8000-0000000025a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000025f1', '00000000-0000-4000-8000-0000000025b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000025f9', '00000000-0000-4000-8000-0000000025e1', 'admin', 'active');
insert into public.weeks (id, club_id, week_start, opens_at, deadline_at, closes_at) values
  ('00000000-0000-4000-8000-0000000025d1', '00000000-0000-4000-8000-0000000025f1', date '2026-12-14',
   now() - interval '1 day', now() + interval '1 day', now() + interval '5 days');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.general() returns uuid language sql security definer as $$
  select id from public.chat_channels where club_id = '00000000-0000-4000-8000-0000000025f1' and slug = 'general'
$$;
grant execute on function pg_temp.general() to authenticated;
create function pg_temp.p(p_name text) returns text language sql security definer as $$
  select '00000000-0000-4000-8000-0000000025f1/' || pg_temp.general() || '/00000000-0000-4000-8000-0000000025a1/' || p_name
$$;
grant execute on function pg_temp.p(text) to authenticated;
create function pg_temp.voice(p_name text, p_duration numeric, p_peaks text default '0123456789')
returns jsonb language sql as $$
  select jsonb_build_object('kind', 'audio', 'path', pg_temp.p(p_name), 'duration', p_duration, 'peaks', p_peaks)
$$;
grant execute on function pg_temp.voice(text, numeric, text) to authenticated;
-- Everything in one test happens at the same instant, so entries sort by kind.
create function pg_temp.feed() returns text language sql security definer as $$
  select coalesce(string_agg(a.kind || ':' || p.first_name || coalesce(':' || t.first_name, '') || coalesce(':' || a.score, ''),
                             ' ' order by a.created_at, a.kind), '')
    from public.club_activity a join public.profiles p on p.id = a.actor_id
    left join public.profiles t on t.id = a.target_id
   where a.club_id = '00000000-0000-4000-8000-0000000025f1'
$$;

-- ------------------------------------------------------------------ voice messages
select is((select 'audio/mp4' = any(allowed_mime_types) and 'audio/webm' = any(allowed_mime_types)
             from storage.buckets where id = 'chat-photos'), true, 'the chat bucket accepts voice recordings');
select pg_temp.login('00000000-0000-4000-8000-0000000025a1');
insert into storage.objects (bucket_id, name, owner_id)
select 'chat-photos', pg_temp.p(n), '00000000-0000-4000-8000-0000000025a1'
  from unnest(array['v.m4a', 'w.webm', 'x.webp']) n;
select lives_ok($$ select public.send_message(pg_temp.general(), '', null, jsonb_build_array(pg_temp.voice('v.m4a', 12.34))) $$,
  'a member sends a voice message');
select is((select photos -> 0 ->> 'kind' || ' ' || (photos -> 0 ->> 'duration') || ' ' || (photos -> 0 ->> 'peaks')
             from public.chat_messages where photos @> '[{"kind":"audio"}]'), 'audio 12.3 0123456789',
  'kind, length and waveform are kept');
select is((select x -> 'last_message' ->> 'media' from jsonb_array_elements(public.chat_overview('00000000-0000-4000-8000-0000000025f1')) x
            where x ->> 'slug' = 'general'), 'audio', 'the chat list knows it''s a voice message');
select throws_ok($$ select public.send_message(pg_temp.general(), '', null, jsonb_build_array(
                     pg_temp.voice('w.webm', 3), jsonb_build_object('path', pg_temp.p('x.webp'), 'w', 1, 'h', 1))) $$,
  'P0001', 'A voice message goes on its own', 'voice messages go alone');
select throws_ok($$ select public.send_message(pg_temp.general(), '', null, jsonb_build_array(pg_temp.voice('w.webm', 200))) $$,
  'P0001', 'Voice messages can be up to 2 minutes', 'up to 2 minutes');
select throws_ok($$ select public.send_message(pg_temp.general(), '', null, jsonb_build_array(pg_temp.voice('w.webm', 3, '<b>'))) $$,
  'P0001', 'Voice messages can be up to 2 minutes', 'the waveform is digits only');
reset role;
select is((select public.message_preview(m) from public.chat_messages m where photos @> '[{"kind":"audio"}]'),
  '🎤 Voice message', 'pushes and previews say "🎤 Voice message"');

-- ------------------------------------------------------------------ latest activity
update public.profiles set avatar_path = '00000000-0000-4000-8000-0000000025a1/new.webp'
 where id = '00000000-0000-4000-8000-0000000025a1';
update public.profiles set avatar_path = '00000000-0000-4000-8000-0000000025a1/newer.webp'
 where id = '00000000-0000-4000-8000-0000000025a1';
select is(pg_temp.feed(), 'photo_changed:Ann', 'a new profile photo shows once (the latest within an hour)');

insert into public.profile_photo_comments (owner_id, photo_key, user_id, body) values
  ('00000000-0000-4000-8000-0000000025a1', 'k', '00000000-0000-4000-8000-0000000025b1', 'Nice'),
  ('00000000-0000-4000-8000-0000000025a1', 'k', '00000000-0000-4000-8000-0000000025a1', 'Thanks');
select is(pg_temp.feed(), 'photo_changed:Ann photo_comment:Bob:Ann',
  'comments on someone''s photo show; comments on your own don''t');

insert into public.weekly_moods (week_id, user_id, score, is_visible) values
  ('00000000-0000-4000-8000-0000000025d1', '00000000-0000-4000-8000-0000000025b1', 4, true),
  ('00000000-0000-4000-8000-0000000025d1', '00000000-0000-4000-8000-0000000025a1', 2, false);
select is(pg_temp.feed(), 'mood:Bob:4 photo_changed:Ann photo_comment:Bob:Ann',
  'shared moods show with their score; hidden ones never do');
update public.weekly_moods set score = 5 where user_id = '00000000-0000-4000-8000-0000000025b1';
select is(pg_temp.feed(), 'mood:Bob:5 photo_changed:Ann photo_comment:Bob:Ann', 'a changed mood replaces the old one');
update public.weekly_moods set is_visible = false where user_id = '00000000-0000-4000-8000-0000000025b1';
select is(pg_temp.feed(), 'photo_changed:Ann photo_comment:Bob:Ann', 'hiding your mood removes it from the feed');

select pg_temp.login('00000000-0000-4000-8000-0000000025b1');
select is((select count(*)::int from public.club_activity), 2, 'members read their club''s feed');
select throws_ok($$ insert into public.club_activity (club_id, actor_id, kind)
                    values ('00000000-0000-4000-8000-0000000025f1', '00000000-0000-4000-8000-0000000025b1', 'mood') $$,
  '42501', null, 'members can''t write to the feed');
select pg_temp.login('00000000-0000-4000-8000-0000000025e1');
select is((select count(*)::int from public.club_activity), 0, 'other clubs see nothing');

select * from finish();
rollback;
