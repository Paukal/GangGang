-- pgTAP: day-before event reminder (18:00) and saving one day of availability.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(11);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000037a1', 'a@eve.test'),
  ('00000000-0000-4000-8000-0000000037b1', 'b@eve.test'),
  ('00000000-0000-4000-8000-0000000037c1', 'c@eve.test');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-0000000037f1', 'Eve Club');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-0000000037f1');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000037f1', '00000000-0000-4000-8000-0000000037a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000037f1', '00000000-0000-4000-8000-0000000037b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000037f1', '00000000-0000-4000-8000-0000000037c1', 'member', 'active');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;

-- A meet in 10 days at 19:00 Vilnius, created long ago; C can't come.
create temp table t (k text primary key, id uuid, at timestamptz);
grant all on t to authenticated;
insert into t (k, at) values ('meet', ((current_date + 10) + time '19:00') at time zone 'Europe/Vilnius');
select pg_temp.login('00000000-0000-4000-8000-0000000037a1');
insert into t (k, id) select 'ev', (public.create_event(
  '00000000-0000-4000-8000-0000000037f1', gen_random_uuid(), 'trip', 'Karaoke', '', (select at from t where k = 'meet'),
  null, 'Old Town', null, null)).id;
select pg_temp.login('00000000-0000-4000-8000-0000000037c1');
select public.set_rsvp((select id from t where k = 'ev'), 'not_attending');
reset role;
update public.events set created_at = now() - interval '7 days' where id = (select id from t where k = 'ev');

create function pg_temp.eve() returns text[] language sql as $$
  select coalesce(array_agg(split_part(p.email, '@', 1) order by p.email), '{}') from public.notifications n
    join public.profiles p on p.id = n.user_id
   where n.dedupe_key = 'event_eve_reminder:' || (select id from t where k = 'ev')
$$;

-- The day before at 17:50: not yet. At 18:05: A and B (C said no), once.
select public.run_event_jobs('00000000-0000-4000-8000-0000000037f1',
  ((current_date + 9) + time '17:50') at time zone 'Europe/Vilnius');
select is(pg_temp.eve(), '{}'::text[], 'not before 18:00 the day before');
select public.run_event_jobs('00000000-0000-4000-8000-0000000037f1',
  ((current_date + 9) + time '18:05') at time zone 'Europe/Vilnius');
select public.run_event_jobs('00000000-0000-4000-8000-0000000037f1',
  ((current_date + 9) + time '21:00') at time zone 'Europe/Vilnius');
select is(pg_temp.eve(), array['a', 'b'], 'sent once, to everyone except those who can''t come');
select is((select left(title, 18) from public.notifications
            where dedupe_key = 'event_eve_reminder:' || (select id from t where k = 'ev') limit 1),
  'Tomorrow: Karaoke', 'says tomorrow');

-- An event created after 18:00 the day before gets no "tomorrow" reminder.
select pg_temp.login('00000000-0000-4000-8000-0000000037a1');
insert into t (k, id) select 'late', (public.create_event(
  '00000000-0000-4000-8000-0000000037f1', gen_random_uuid(), 'trip', 'Late plan', '', (select at from t where k = 'meet'),
  null, '', null, null)).id;
reset role;
update public.events set created_at = ((current_date + 9) + time '20:00') at time zone 'Europe/Vilnius'
 where id = (select id from t where k = 'late');
select public.run_event_jobs('00000000-0000-4000-8000-0000000037f1',
  ((current_date + 9) + time '22:00') at time zone 'Europe/Vilnius');
select is((select count(*)::int from public.notifications
            where dedupe_key = 'event_eve_reminder:' || (select id from t where k = 'late')), 0,
  'skipped for events created after 18:00 the day before');

-- ---------------------------------------------------------------- one day at a time
select pg_temp.login('00000000-0000-4000-8000-0000000037b1');
select lives_ok($$ select public.set_my_day('00000000-0000-4000-8000-0000000037f1', current_date + 21, 'available') $$,
  'a day three weeks ahead (its week is created)');
select is((select a.state::text from public.weekly_availability a join public.weeks w on w.id = a.week_id
            where w.club_id = '00000000-0000-4000-8000-0000000037f1' and a.user_id = '00000000-0000-4000-8000-0000000037b1'
              and w.week_start + a.day - 1 = current_date + 21), 'available', 'saved on the right day');
select public.set_my_day('00000000-0000-4000-8000-0000000037f1', current_date + 21, 'maybe');
select is((select count(*)::int from public.weekly_availability a join public.weeks w on w.id = a.week_id
            where w.club_id = '00000000-0000-4000-8000-0000000037f1' and a.user_id = '00000000-0000-4000-8000-0000000037b1'),
  1, 'changing it keeps one row');
select public.set_my_day('00000000-0000-4000-8000-0000000037f1', current_date + 21, null);
select is((select count(*)::int from public.weekly_availability a join public.weeks w on w.id = a.week_id
            where w.club_id = '00000000-0000-4000-8000-0000000037f1' and a.user_id = '00000000-0000-4000-8000-0000000037b1'),
  0, 'null clears it');
select throws_ok($$ select public.set_my_day('00000000-0000-4000-8000-0000000037f1', current_date - 14, 'available') $$,
  'P0001', null, 'past weeks are locked');

-- My mood this week stays when I change one day.
reset role;
select public.ensure_week('00000000-0000-4000-8000-0000000037f1',
  public.club_week_start('00000000-0000-4000-8000-0000000037f1', now()));
insert into public.weekly_moods (week_id, user_id, score)
select w.id, '00000000-0000-4000-8000-0000000037b1', 4 from public.weeks w
 where w.club_id = '00000000-0000-4000-8000-0000000037f1'
   and w.week_start = public.club_week_start('00000000-0000-4000-8000-0000000037f1', now());
select pg_temp.login('00000000-0000-4000-8000-0000000037b1');
select public.set_my_day('00000000-0000-4000-8000-0000000037f1', (now() at time zone 'Europe/Vilnius')::date, 'available');
reset role;
select is((select score::int from public.weekly_moods where user_id = '00000000-0000-4000-8000-0000000037b1'), 4,
  'mood isn''t touched');

select pg_temp.login('00000000-0000-4000-8000-0000000037c1');
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-0000000099a1","role":"authenticated"}';
select throws_ok($$ select public.set_my_day('00000000-0000-4000-8000-0000000037f1', current_date, 'available') $$,
  '42501', null, 'non-members can''t');

select * from finish();
rollback;
