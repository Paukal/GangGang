-- pgTAP: Meet clears when a new organizer turn starts (files queued for deletion), admins clear
-- Announcements, and Trips and activities is no longer a default channel.
begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(10);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000046a1', 'a@clear.test'),
  ('00000000-0000-4000-8000-0000000046b1', 'b@clear.test');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-0000000046f1', 'Clear Club');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-0000000046f1');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000046f1', '00000000-0000-4000-8000-0000000046a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000046f1', '00000000-0000-4000-8000-0000000046b1', 'member', 'active');
select public.ensure_default_channels('00000000-0000-4000-8000-0000000046f1');

create function pg_temp.ch(p_slug text) returns uuid language sql as $$
  select id from public.chat_channels where club_id = '00000000-0000-4000-8000-0000000046f1' and slug = p_slug
$$;
create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.msg(p_slug text, p_body text, p_at timestamptz, p_photo text) returns void language sql as $$
  insert into public.chat_messages (channel_id, club_id, sender_id, kind, body, created_at, photos)
  values (pg_temp.ch(p_slug), '00000000-0000-4000-8000-0000000046f1', '00000000-0000-4000-8000-0000000046b1',
          'user', p_body, p_at,
          case when p_photo is null then '[]'::jsonb else jsonb_build_array(jsonb_build_object('path', p_photo)) end)
$$;

select is((select array_agg(slug order by position) from public.chat_channels
            where club_id = '00000000-0000-4000-8000-0000000046f1'),
  array['general', 'weekly', 'announcements'], 'default channels: no Trips and activities');
select ok((select clears_each_turn from public.chat_channels where id = pg_temp.ch('weekly')),
  'Meet clears each turn');

-- Last week's turn and messages; this week's turn starts now.
insert into storage.objects (bucket_id, name) values
  ('chat-photos', 'clubx/meet/old.jpg'),
  ('chat-photos', 'clubx/ann/poster.jpg');
insert into public.organizer_assignments (club_id, week_id, user_id, source)
values ('00000000-0000-4000-8000-0000000046f1',
        (public.ensure_week('00000000-0000-4000-8000-0000000046f1',
          public.club_week_start('00000000-0000-4000-8000-0000000046f1') - 7)).id,
        '00000000-0000-4000-8000-0000000046a1', 'override');
select pg_temp.msg('weekly', 'Old plan', now() - interval '8 days', 'clubx/meet/old.jpg');
select pg_temp.msg('general', 'Old chat', now() - interval '8 days', null);
select public.ensure_turn('00000000-0000-4000-8000-0000000046f1',
  (now() at time zone 'Europe/Vilnius')::date);
select pg_temp.msg('weekly', 'New plan', now(), null);

select ok(public.run_turn_clears('00000000-0000-4000-8000-0000000046f1', now()) >= 1, 'the new turn clears Meet');
select is((select string_agg(body, ',' order by created_at) from public.chat_messages
            where channel_id = pg_temp.ch('weekly') and kind = 'user'), 'New plan',
  'messages from before the turn are gone, newer ones stay');
select ok(exists (select 1 from public.storage_cleanup where bucket = 'chat-photos' and name = 'clubx/meet/old.jpg'),
  'their files are queued for deletion');
select is((select count(*)::int from public.chat_messages where channel_id = pg_temp.ch('general')), 1,
  'other chats aren''t touched');
select is(public.run_turn_clears('00000000-0000-4000-8000-0000000046f1', now()), 0, 'once per turn');

-- Announcements: admins only, that chat only.
select pg_temp.msg('announcements', 'Dues', now() - interval '1 hour', 'clubx/ann/poster.jpg');
select pg_temp.login('00000000-0000-4000-8000-0000000046b1');
select throws_ok(format($$ select public.clear_channel(%L) $$, pg_temp.ch('announcements')),
  '42501', null, 'members can''t clear Announcements');
select pg_temp.login('00000000-0000-4000-8000-0000000046a1');
select throws_ok(format($$ select public.clear_channel(%L) $$, pg_temp.ch('general')),
  'P0001', null, 'only Announcements can be cleared');
select is(public.clear_channel(pg_temp.ch('announcements')), 1, 'an admin clears Announcements');

select * from finish();
rollback;
