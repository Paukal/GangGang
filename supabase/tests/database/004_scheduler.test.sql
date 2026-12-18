-- pgTAP: weekly scheduler steps run once, at the right local times, safely retried.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(11);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000004a1', 'a@sched.test'),
  ('00000000-0000-4000-8000-0000000004b1', 'b@sched.test'),
  ('00000000-0000-4000-8000-0000000004c1', 'c@sched.test');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-00000000a0c1', 'Sched Club');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-00000000a0c1');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-00000000a0c1', '00000000-0000-4000-8000-0000000004a1', 'admin', 'active');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-00000000a0c1', '00000000-0000-4000-8000-0000000004b1', 'member', 'active');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-00000000a0c1', '00000000-0000-4000-8000-0000000004c1', 'member', 'paused');

create function pg_temp.run(p_now timestamptz) returns jsonb language sql as $$
  select public.run_club_jobs('00000000-0000-4000-8000-00000000a0c1', p_now) -> 'ran';
$$;
create function pg_temp.count(p_category text) returns int language sql as $$
  select count(*)::int from public.notifications
  where club_id = '00000000-0000-4000-8000-00000000a0c1' and category = p_category;
$$;

-- Sunday 23:30 local (21:30Z, winter): previous week, nothing to open for 2026-12-14 yet.
select is(pg_temp.run('2026-12-13 21:30:00+00'), '["week_open", "organizer_summary"]'::jsonb,
  'Sunday night: previous week''s steps catch up (reminders skipped after deadline)');

-- Monday 00:00 local = Sunday 22:00Z.
select is(pg_temp.run('2026-12-13 22:00:00+00'), '["week_open"]'::jsonb, 'Monday 00:00 local: week opens');
select is(pg_temp.run('2026-12-13 22:15:00+00'), '[]'::jsonb, 'next tick: nothing runs twice');
select is(
  (select count(*)::int from public.organizer_assignments a join public.weeks w on w.id = a.week_id
    where w.club_id = '00000000-0000-4000-8000-00000000a0c1' and w.week_start = '2026-12-14'),
  1, 'organizer assigned when week opens');
select is(
  (select count(*)::int from public.notifications
    where club_id = '00000000-0000-4000-8000-00000000a0c1' and dedupe_key = 'availability_open:2026-12-14'),
  2, 'availability_open sent to active members only (paused excluded)');

-- A submits before the Monday 18:00 reminder.
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000004a1","role":"authenticated"}', true);
insert into public.weekly_availability (week_id, user_id, day, state)
select w.id, '00000000-0000-4000-8000-0000000004a1', d, 'available'
from public.weeks w, generate_series(1, 7) d
where w.club_id = '00000000-0000-4000-8000-00000000a0c1' and w.week_start = '2026-12-14';

-- Monday 18:00 local = 16:00Z.
select is(pg_temp.run('2026-12-14 16:00:00+00'), '["availability_reminder:1"]'::jsonb, 'Monday 18:00: first reminder');
select is(
  (select array_agg(split_part(p.email, '@', 1)) from public.notifications n join public.profiles p on p.id = n.user_id
    where n.dedupe_key = 'availability_reminder:2026-12-14:1'),
  array['b'], 'reminder only to active members who have not submitted');

-- Scheduler was down Tuesday; it comes back Wednesday 10:30 local, after the deadline.
select is(pg_temp.run('2026-12-16 08:30:00+00'), '["organizer_summary"]'::jsonb,
  'missed reminder after deadline is skipped; organizer summary sent');
select is(pg_temp.count('organizer_summary'), 2, 'one summary per week');

-- Summer time: Monday 00:00 local = Sunday 21:00Z.
select is(pg_temp.run('2026-06-14 20:59:00+00'), '["week_open", "organizer_summary"]'::jsonb,
  'summer: 23:59 local Sunday still belongs to previous week');
select is(pg_temp.run('2026-06-14 21:00:00+00'), '["week_open"]'::jsonb,
  'summer: week opens at Monday 00:00 local (21:00Z)');

select * from finish();
rollback;
