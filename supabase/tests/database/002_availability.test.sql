-- pgTAP: weeks, availability submission and mood privacy.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(17);

-- Fixtures: a club with two members, plus an outsider.
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000002a1', 'a@avail.test'),
  ('00000000-0000-4000-8000-0000000002b1', 'b@avail.test'),
  ('00000000-0000-4000-8000-0000000002c1', 'c@avail.test');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-00000000a0a1', 'Avail Club');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-00000000a0a1');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-00000000a0a1', '00000000-0000-4000-8000-0000000002a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-00000000a0a1', '00000000-0000-4000-8000-0000000002b1', 'member', 'active');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.days(p_states text[]) returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('day', d, 'state', s)) from unnest(p_states) with ordinality t(s, d);
$$;

-- ---------------------------------------------------------------------------
-- Week records & DST
-- ---------------------------------------------------------------------------
select is(
  (public.ensure_week('00000000-0000-4000-8000-00000000a0a1', '2026-03-30')).opens_at,
  '2026-03-29 21:00:00+00'::timestamptz,
  'summer week opens Monday 00:00 Vilnius (UTC+3)'
);
select is(
  (public.ensure_week('00000000-0000-4000-8000-00000000a0a1', '2026-03-23')).closes_at,
  '2026-03-29 21:00:00+00'::timestamptz,
  'week spanning DST start closes at next Monday 00:00 local'
);
select is(
  (public.ensure_week('00000000-0000-4000-8000-00000000a0a1', '2026-12-14')).deadline_at,
  '2026-12-15 18:00:00+00'::timestamptz,
  'winter deadline Tuesday 20:00 Vilnius (UTC+2)'
);
select public.ensure_week('00000000-0000-4000-8000-00000000a0a1', '2026-12-14');
select is(
  (select count(*)::int from public.weeks where club_id = '00000000-0000-4000-8000-00000000a0a1' and week_start = '2026-12-14'),
  1, 'ensure_week is idempotent'
);
select throws_ok(
  $$ select public.ensure_week('00000000-0000-4000-8000-00000000a0a1', '2026-12-15') $$,
  null, null, 'ensure_week rejects non-Monday'
);

-- Current (open) week for submissions.
create temp table cur as
  select (public.ensure_week('00000000-0000-4000-8000-00000000a0a1',
          public.club_week_start('00000000-0000-4000-8000-00000000a0a1'))).id as week_id;
grant select on cur to authenticated;

-- ---------------------------------------------------------------------------
-- Submissions
-- ---------------------------------------------------------------------------
select pg_temp.login('00000000-0000-4000-8000-0000000002b1');
select lives_ok(
  $$ select public.submit_week((select week_id from cur),
       pg_temp.days(array['available','available','maybe','unavailable','available','maybe','unavailable']),
       2::smallint, 'Rough week', false) $$,
  'member submits availability + hidden mood'
);
select lives_ok(
  $$ select public.submit_week((select week_id from cur),
       pg_temp.days(array['available','available','available','unavailable','available','maybe','unavailable']),
       2::smallint, 'Rough week', false) $$,
  'member edits submission'
);
select is(
  (select state::text from public.weekly_availability where week_id = (select week_id from cur) and day = 3),
  'available', 'edit updated the day'
);
select throws_ok(
  $$ select public.submit_week((select week_id from cur), pg_temp.days(array['available','available'])) $$,
  '22023', null, 'all 7 days are required'
);
select throws_ok(
  $$ insert into public.weekly_availability (week_id, user_id, day, state)
     values ((select week_id from cur), '00000000-0000-4000-8000-0000000002a1', 1, 'available') $$,
  '42501', null, 'direct writes are not allowed (RPC only)'
);
select throws_ok(
  $$ select public.submit_week(
       (select id from public.weeks where club_id = '00000000-0000-4000-8000-00000000a0a1' and week_start = '2026-03-23'),
       pg_temp.days(array['available','available','available','available','available','available','available'])) $$,
  'P0001', null, 'past weeks are closed'
);

-- Admin view: hidden mood not visible, but counted.
select pg_temp.login('00000000-0000-4000-8000-0000000002a1');
select is((select count(*)::int from public.weekly_availability where week_id = (select week_id from cur)), 7,
  'fellow member sees availability matrix rows');
select is((select count(*)::int from public.weekly_moods where week_id = (select week_id from cur)), 0,
  'hidden mood is not visible to others');
select is((public.week_summary((select week_id from cur)) -> 'mood' ->> 'count')::int, 1,
  'hidden mood still counts in summary');
select is((public.week_summary((select week_id from cur)) -> 'missing' -> 0 ->> 'user_id'),
  '00000000-0000-4000-8000-0000000002a1', 'summary lists members who have not submitted');

select pg_temp.login('00000000-0000-4000-8000-0000000002b1');
select is((select count(*)::int from public.weekly_moods where week_id = (select week_id from cur)), 1,
  'member sees own hidden mood');

-- Outsider
select pg_temp.login('00000000-0000-4000-8000-0000000002c1');
select throws_ok($$ select public.week_summary((select week_id from cur)) $$, 'P0002', null,
  'outsider cannot read week summary');

reset role;
select * from finish();
rollback;
