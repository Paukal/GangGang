-- pgTAP: location sharing. Spot or live (15/60 min), one live share per person, only the sender
-- moves the pin and only while live, usual posting rules, previews.
begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(16);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000027a1', 'a@loc.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000027b1', 'b@loc.test', '{"given_name":"Bob"}'),
  ('00000000-0000-4000-8000-0000000027e1', 'e@loc.test', '{"given_name":"Eve"}');
insert into public.clubs (id, name) values
  ('00000000-0000-4000-8000-0000000027f1', 'Loc Club'), ('00000000-0000-4000-8000-0000000027f9', 'Other');
insert into public.club_settings (club_id) values
  ('00000000-0000-4000-8000-0000000027f1'), ('00000000-0000-4000-8000-0000000027f9');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000027f1', '00000000-0000-4000-8000-0000000027a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000027f1', '00000000-0000-4000-8000-0000000027b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000027f9', '00000000-0000-4000-8000-0000000027e1', 'admin', 'active');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.chan(p_slug text) returns uuid language sql security definer as $$
  select id from public.chat_channels where club_id = '00000000-0000-4000-8000-0000000027f1' and slug = p_slug
$$;
grant execute on function pg_temp.chan(text) to authenticated;
create table pg_temp.ids (name text primary key, id uuid);
grant all on pg_temp.ids to authenticated;

select pg_temp.login('00000000-0000-4000-8000-0000000027b1');
insert into pg_temp.ids select 'spot', (public.send_location(pg_temp.chan('general'), 54.687157, 25.279652, 12)).id;
select is((select (location ->> 'lat') || ',' || (location ->> 'lng') || ' ' || (location ->> 'acc') || ' ' || (live_until is null)::text
             from public.chat_messages where id = (select id from pg_temp.ids where name = 'spot')),
  '54.687157,25.279652 12 true', 'a spot is stored with its accuracy and isn''t live');
insert into pg_temp.ids select 'live1', (public.send_location(pg_temp.chan('general'), 54.68, 25.28, 20, 15)).id;
select ok((select live_until between now() + interval '14 minutes' and now() + interval '16 minutes'
             from public.chat_messages where id = (select id from pg_temp.ids where name = 'live1')),
  'live for 15 minutes');
select throws_ok($$ select public.send_location(pg_temp.chan('general'), 54.68, 25.28, 20, 30) $$,
  'P0001', 'Live location is shared for 15 minutes or 1 hour', 'only 15 minutes or 1 hour');
select throws_ok($$ select public.send_location(pg_temp.chan('general'), 95, 25.28) $$,
  'P0001', 'That location doesn''t look right', 'impossible coordinates are refused');
select throws_ok($$ select public.send_location(pg_temp.chan('announcements'), 54.68, 25.28) $$,
  '42501', 'Only admins can post announcements', 'the usual posting rules apply');

-- Moving and stopping.
select lives_ok($$ select public.update_live_location((select id from pg_temp.ids where name = 'live1'), 54.69, 25.29, 8) $$,
  'the sender moves their live pin');
select is((select location ->> 'lat' from public.chat_messages where id = (select id from pg_temp.ids where name = 'live1')),
  '54.690000', 'the pin moved');
select throws_ok($$ select public.update_live_location((select id from pg_temp.ids where name = 'spot'), 1, 1) $$,
  'P0001', 'This live location has ended', 'a plain spot can''t be moved');

insert into pg_temp.ids select 'live2', (public.send_location(pg_temp.chan('general'), 54.70, 25.30, 5, 60)).id;
select is((select live_until <= now() from public.chat_messages where id = (select id from pg_temp.ids where name = 'live1')),
  true, 'starting a new live share ends the old one');
select throws_ok($$ select public.update_live_location((select id from pg_temp.ids where name = 'live1'), 1, 1) $$,
  'P0001', 'This live location has ended', 'an ended share can''t be moved');

select pg_temp.login('00000000-0000-4000-8000-0000000027a1');
select throws_ok($$ select public.update_live_location((select id from pg_temp.ids where name = 'live2'), 1, 1) $$,
  'P0001', 'This live location has ended', 'nobody else can move your pin');
select throws_ok($$ select public.stop_live_location((select id from pg_temp.ids where name = 'live2')) $$,
  'P0001', 'Live location not found', 'nobody else can stop it');
select throws_ok($$ update public.chat_messages set location = '{"lat":1,"lng":1}' $$,
  '42501', null, 'locations can''t be changed directly');

select pg_temp.login('00000000-0000-4000-8000-0000000027b1');
select lives_ok($$ select public.stop_live_location((select id from pg_temp.ids where name = 'live2')) $$, 'the sender stops early');

select pg_temp.login('00000000-0000-4000-8000-0000000027e1');
select throws_ok($$ select public.send_location(pg_temp.chan('general'), 54.68, 25.28) $$,
  '42501', 'Channel not found', 'other clubs can''t post');

reset role;
select is((select string_agg(public.message_preview(m), ' / ' order by m.created_at, m.live_until nulls first)
             from public.chat_messages m where m.channel_id = pg_temp.chan('general') and m.location is not null),
  '📍 Location / 📍 Live location / 📍 Live location', 'previews and pushes say 📍');

select * from finish();
rollback;
