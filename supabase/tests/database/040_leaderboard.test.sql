-- pgTAP: leaderboard periods and ranks, streaks, points notifications and the "organized" feed line.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(12);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000040a1', 'a@lead.test'),
  ('00000000-0000-4000-8000-0000000040b1', 'b@lead.test'),
  ('00000000-0000-4000-8000-0000000040c1', 'c@lead.test'),
  ('00000000-0000-4000-8000-0000000040d1', 'd@lead.test');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-0000000040f1', 'Lead Club');
insert into public.club_settings (club_id, scores_since) values ('00000000-0000-4000-8000-0000000040f1', current_date - 90);
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000040f1', '00000000-0000-4000-8000-0000000040a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000040f1', '00000000-0000-4000-8000-0000000040b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000040f1', '00000000-0000-4000-8000-0000000040c1', 'member', 'active');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
-- "a:10 c:10 b:0" for a period, in rank order.
create function pg_temp.board(p_period text) returns text language sql as $$
  select string_agg(left(u.email, 1) || ':' || l.points, ' ' order by l.rank, u.email)
    from public.club_leaderboard('00000000-0000-4000-8000-0000000040f1', p_period) l
    join public.profiles u on u.id = l.user_id
$$;
create function pg_temp.event(p_id uuid, p_at timestamptz, p_org uuid, p_title text) returns void language sql as $$
  insert into public.events (id, club_id, request_id, week_start, category, title, starts_at, ends_at, organizer_id, created_by)
  values (p_id, '00000000-0000-4000-8000-0000000040f1', gen_random_uuid(),
          public.club_week_start('00000000-0000-4000-8000-0000000040f1', p_at), 'weekly', p_title,
          p_at, p_at + interval '2 hours', p_org, p_org);
$$;

-- A went to something 40 days ago (an earlier month); C went to something right now.
select pg_temp.event('00000000-0000-4000-8000-0000000040e1', now() - interval '40 days', '00000000-0000-4000-8000-0000000040b1', 'Old trip');
select pg_temp.event('00000000-0000-4000-8000-0000000040e2', now(), '00000000-0000-4000-8000-0000000040b1', 'Bowling');
insert into public.event_checkins (event_id, user_id, club_id) values
  ('00000000-0000-4000-8000-0000000040e1', '00000000-0000-4000-8000-0000000040a1', '00000000-0000-4000-8000-0000000040f1'),
  ('00000000-0000-4000-8000-0000000040e2', '00000000-0000-4000-8000-0000000040c1', '00000000-0000-4000-8000-0000000040f1');
select public.settle_event_attendance('00000000-0000-4000-8000-0000000040e1', now());
select public.settle_event_attendance('00000000-0000-4000-8000-0000000040e2', now());

select pg_temp.login('00000000-0000-4000-8000-0000000040b1');
select is(pg_temp.board('all'), 'a:10 c:10 b:0', 'all time: everything counts, ranked');
select is(pg_temp.board('month'), 'c:10 a:0 b:0', 'this month: only this month''s points');
select is(pg_temp.board('week'), 'c:10 a:0 b:0', 'this week: only this week''s points');
select is((select attend_streak from public.club_leaderboard('00000000-0000-4000-8000-0000000040f1')
            where user_id = '00000000-0000-4000-8000-0000000040c1'), 1, 'streak: events attended in a row');
select is((select attend_streak from public.club_leaderboard('00000000-0000-4000-8000-0000000040f1')
            where user_id = '00000000-0000-4000-8000-0000000040a1'), 0, 'missing the latest event ends the streak');

select pg_temp.login('00000000-0000-4000-8000-0000000040d1');
select is((select count(*)::int from public.club_leaderboard('00000000-0000-4000-8000-0000000040f1')), 0,
  'non-members see nothing');
reset role;

select is((select body from public.notifications where dedupe_key = 'points_attended:00000000-0000-4000-8000-0000000040e2:00000000-0000-4000-8000-0000000040c1'),
  'You''re #1 with 10 points.', 'a points notification with the rank');

-- B's organizing history: failed 5 weeks ago, organized 4 weeks ago, then a real meet 2 weeks ago.
create temp table wk as select n, (public.ensure_week('00000000-0000-4000-8000-0000000040f1',
  public.club_week_start('00000000-0000-4000-8000-0000000040f1', now()) - 7 * n)).id as id
  from (values (5), (4), (2)) v(n);
insert into public.points_ledger (club_id, user_id, kind, delta, week_id, source, reason) values
  ('00000000-0000-4000-8000-0000000040f1', '00000000-0000-4000-8000-0000000040b1', 'failed', 1, (select id from wk where n = 5), 'auto', 'x'),
  ('00000000-0000-4000-8000-0000000040f1', '00000000-0000-4000-8000-0000000040b1', 'organized', 1, (select id from wk where n = 4), 'auto', 'x');
insert into public.organizer_assignments (club_id, week_id, user_id, source) values
  ('00000000-0000-4000-8000-0000000040f1', (select id from wk where n = 2), '00000000-0000-4000-8000-0000000040b1', 'override');
select pg_temp.event('00000000-0000-4000-8000-0000000040e3',
  (public.club_week_start('00000000-0000-4000-8000-0000000040f1', now()) - 14 + time '19:00') at time zone 'Europe/Vilnius',
  '00000000-0000-4000-8000-0000000040b1', 'Karaoke');
insert into public.event_checkins (event_id, user_id, club_id) values
  ('00000000-0000-4000-8000-0000000040e3', '00000000-0000-4000-8000-0000000040a1', '00000000-0000-4000-8000-0000000040f1'),
  ('00000000-0000-4000-8000-0000000040e3', '00000000-0000-4000-8000-0000000040c1', '00000000-0000-4000-8000-0000000040f1');
select public.run_score_jobs('00000000-0000-4000-8000-0000000040f1', now());

select is((select detail from public.club_activity where kind = 'organized'
            and actor_id = '00000000-0000-4000-8000-0000000040b1'), 'Karaoke', 'Home feed: "organized Karaoke"');
select is((select title from public.notifications where dedupe_key = 'points_week:' || (select id from wk where n = 2)),
  '+20 for organizing Karaoke', 'the organizer is told about the +20');
select is((select count(*)::int from public.notifications where category = 'points'
            and dedupe_key like 'points_attended:00000000-0000-4000-8000-0000000040e3:%'), 2,
  'everyone who came is told about the +10');

select pg_temp.login('00000000-0000-4000-8000-0000000040a1');
select is((select organize_streak from public.club_leaderboard('00000000-0000-4000-8000-0000000040f1')
            where user_id = '00000000-0000-4000-8000-0000000040b1'), 2, 'streak: meets organized in a row since the last failed week');
select is((select points from public.club_leaderboard('00000000-0000-4000-8000-0000000040f1')
            where user_id = '00000000-0000-4000-8000-0000000040b1'), 20, 'all time is never reset (2 organized, 1 failed)');

select * from finish();
rollback;
