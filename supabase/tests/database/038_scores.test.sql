-- pgTAP: check-ins, organizer confirmation, weekly organized/failed and admin score changes.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(16);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000038a1', 'a@score.test'),
  ('00000000-0000-4000-8000-0000000038b1', 'b@score.test'),
  ('00000000-0000-4000-8000-0000000038c1', 'c@score.test'),
  ('00000000-0000-4000-8000-0000000038d1', 'd@score.test');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-0000000038f1', 'Score Club');
insert into public.club_settings (club_id, scores_since) values ('00000000-0000-4000-8000-0000000038f1', current_date - 60);
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000038f1', '00000000-0000-4000-8000-0000000038a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000038f1', '00000000-0000-4000-8000-0000000038b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000038f1', '00000000-0000-4000-8000-0000000038c1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000038f1', '00000000-0000-4000-8000-0000000038d1', 'member', 'active');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.score(p_user uuid) returns text language sql as $$
  select s.attended || '/' || s.organized || '/' || s.failed || '=' || s.points
    from public.club_scores('00000000-0000-4000-8000-0000000038f1') s where s.user_id = p_user
$$;

create temp table t (k text primary key, id uuid);
grant all on t to authenticated;

-- An event running right now (started 30 min ago), organized by B.
insert into public.events (id, club_id, request_id, week_start, category, title, starts_at, ends_at, organizer_id, created_by)
values ('00000000-0000-4000-8000-0000000038e1', '00000000-0000-4000-8000-0000000038f1', gen_random_uuid(),
        public.club_week_start('00000000-0000-4000-8000-0000000038f1', now()), 'weekly', 'Bowling',
        now() - interval '30 minutes', now() + interval '2 hours',
        '00000000-0000-4000-8000-0000000038b1', '00000000-0000-4000-8000-0000000038b1');

-- C and D check in; D changes their mind.
select pg_temp.login('00000000-0000-4000-8000-0000000038c1');
select lives_ok($$ select public.check_in('00000000-0000-4000-8000-0000000038e1') $$, 'a member checks in during the event');
select pg_temp.login('00000000-0000-4000-8000-0000000038d1');
select public.check_in('00000000-0000-4000-8000-0000000038e1');
select public.check_in('00000000-0000-4000-8000-0000000038e1', false);
select is((select count(*)::int from public.event_checkins where event_id = '00000000-0000-4000-8000-0000000038e1'),
  1, 'checking out removes the check-in');

-- Only the organizer (or an admin) confirms.
select throws_ok($$ select public.confirm_attendance('00000000-0000-4000-8000-0000000038e1',
  array['00000000-0000-4000-8000-0000000038d1'::uuid]) $$, '42501', null, 'others can''t confirm who came');

-- B confirms: B, C and D were there.
select pg_temp.login('00000000-0000-4000-8000-0000000038b1');
select public.confirm_attendance('00000000-0000-4000-8000-0000000038e1', array[
  '00000000-0000-4000-8000-0000000038b1', '00000000-0000-4000-8000-0000000038c1', '00000000-0000-4000-8000-0000000038d1']::uuid[]);
select is(pg_temp.score('00000000-0000-4000-8000-0000000038d1'), '1/0/0=10', 'confirmed attendance gives 10 points');
select is(pg_temp.score('00000000-0000-4000-8000-0000000038a1'), '0/0/0=0', 'not there: no points');
select throws_ok($$ select public.check_in('00000000-0000-4000-8000-0000000038e1') $$, 'P0001', null,
  'no check-ins once the list is final');

-- Check-in isn't open long before an event.
reset role;
insert into public.events (id, club_id, request_id, week_start, category, title, starts_at, organizer_id, created_by)
values ('00000000-0000-4000-8000-0000000038e2', '00000000-0000-4000-8000-0000000038f1', gen_random_uuid(),
        public.club_week_start('00000000-0000-4000-8000-0000000038f1', now() + interval '3 days'), 'trip', 'Later',
        now() + interval '3 days', '00000000-0000-4000-8000-0000000038a1', '00000000-0000-4000-8000-0000000038a1');
select pg_temp.login('00000000-0000-4000-8000-0000000038c1');
select throws_ok($$ select public.check_in('00000000-0000-4000-8000-0000000038e2') $$, 'P0001', null,
  'check-in opens 1 hour before');

-- An unconfirmed event: organizer asked the next morning, check-ins count after 48 h.
reset role;
insert into public.events (id, club_id, request_id, week_start, category, title, starts_at, ends_at, organizer_id, created_by)
values ('00000000-0000-4000-8000-0000000038e3', '00000000-0000-4000-8000-0000000038f1', gen_random_uuid(),
        public.club_week_start('00000000-0000-4000-8000-0000000038f1', now()), 'other', 'Picnic',
        now() - interval '1 hour', now() + interval '1 hour',
        '00000000-0000-4000-8000-0000000038a1', '00000000-0000-4000-8000-0000000038a1');
insert into public.event_checkins (event_id, user_id, club_id) values
  ('00000000-0000-4000-8000-0000000038e3', '00000000-0000-4000-8000-0000000038c1', '00000000-0000-4000-8000-0000000038f1');
select public.run_score_jobs('00000000-0000-4000-8000-0000000038f1', now() + interval '2 days');
select is((select count(*)::int from public.notifications where dedupe_key = 'attendance_ask:00000000-0000-4000-8000-0000000038e3'),
  1, 'the organizer is asked who came');
select is(pg_temp.score('00000000-0000-4000-8000-0000000038c1'), '1/0/0=10', 'not settled before the list locks');
select public.run_score_jobs('00000000-0000-4000-8000-0000000038f1', now() + interval '4 days');
select public.run_score_jobs('00000000-0000-4000-8000-0000000038f1', now() + interval '5 days');
select is(pg_temp.score('00000000-0000-4000-8000-0000000038c1'), '2/0/0=20', 'check-ins count after 48 h, once');

-- Weeks: B organized one (2 others came), A failed one (no event).
insert into t (k, id) values ('w1', (public.ensure_week('00000000-0000-4000-8000-0000000038f1',
  public.club_week_start('00000000-0000-4000-8000-0000000038f1', now()))).id);
insert into t (k, id) values ('w0', (public.ensure_week('00000000-0000-4000-8000-0000000038f1',
  public.club_week_start('00000000-0000-4000-8000-0000000038f1', now()) - 7)).id);
insert into public.organizer_assignments (club_id, week_id, user_id, source) values
  ('00000000-0000-4000-8000-0000000038f1', (select id from t where k = 'w1'), '00000000-0000-4000-8000-0000000038b1', 'override'),
  ('00000000-0000-4000-8000-0000000038f1', (select id from t where k = 'w0'), '00000000-0000-4000-8000-0000000038a1', 'override');
-- Evaluate immediately before this turn's actual deadline, independent of today's weekday.
select public.run_score_jobs('00000000-0000-4000-8000-0000000038f1',
  (select public.turn_end_at(club_id, ends_on) + interval '3 days' - interval '1 second'
     from public.organizer_assignments where week_id = (select id from t where k = 'w0')));
select is((select count(*)::int from public.points_ledger where week_id = (select id from t where k = 'w0')),
  0, 'a week isn''t scored until 3 days after it ends');
select public.run_score_jobs('00000000-0000-4000-8000-0000000038f1', now() + interval '11 days');
select public.run_score_jobs('00000000-0000-4000-8000-0000000038f1', now() + interval '12 days');
select is(pg_temp.score('00000000-0000-4000-8000-0000000038b1'), '1/1/0=30', 'organized: +20 (plus attending)');
select is(pg_temp.score('00000000-0000-4000-8000-0000000038a1'), '0/0/1=0', 'failed: -20, but never below 0');

-- Admin sets numbers; members can't.
select pg_temp.login('00000000-0000-4000-8000-0000000038c1');
select throws_ok($$ select public.set_member_score('00000000-0000-4000-8000-0000000038f1',
  '00000000-0000-4000-8000-0000000038c1', 99, 0, 0, 'cheat') $$, '42501', null, 'members can''t change scores');
select pg_temp.login('00000000-0000-4000-8000-0000000038a1');
select public.set_member_score('00000000-0000-4000-8000-0000000038f1', '00000000-0000-4000-8000-0000000038c1', 5, 1, 1, 'Old history');
select is(pg_temp.score('00000000-0000-4000-8000-0000000038c1'), '5/1/1=50', 'admin sets the numbers');
select is((select count(*)::int from public.points_ledger
            where user_id = '00000000-0000-4000-8000-0000000038c1' and source = 'admin' and reason = 'Old history'),
  3, 'each change is kept with its reason');

select * from finish();
rollback;
