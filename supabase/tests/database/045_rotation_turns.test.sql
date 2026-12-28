-- pgTAP: organizer turns of 1–6 days or 1–24 weeks: setting, creating turns, scoring, points
-- (day turns: +10 organized, +5 attended, no penalty; week turns: one meet per turn), creating
-- events during a turn, and old week-id callers.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(19);

-- The relative turn below can stay in one calendar month or cross into the
-- next. Exercise both documented formats regardless of the week CI runs.
select is(public.turn_text(date '2026-12-04', date '2026-12-20'), '4–20 Dec',
  'a same-month turn prints the month once');
select is(public.turn_text(date '2026-12-28', date '2027-01-17'), '28 Dec – 17 Jan',
  'a cross-month turn names both months');

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000045a1', 'a@turn.test'),
  ('00000000-0000-4000-8000-0000000045b1', 'b@turn.test'),
  ('00000000-0000-4000-8000-0000000045c1', 'c@turn.test'),
  ('00000000-0000-4000-8000-0000000045d1', 'd@turn.test');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-0000000045f1', 'Turn Club');
insert into public.club_settings (club_id, scores_since) values ('00000000-0000-4000-8000-0000000045f1', current_date - 90);
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000045f1', '00000000-0000-4000-8000-0000000045a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000045f1', '00000000-0000-4000-8000-0000000045b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000045f1', '00000000-0000-4000-8000-0000000045c1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000045f1', '00000000-0000-4000-8000-0000000045d1', 'member', 'active');
insert into public.organizer_rotation (club_id, user_id, position, eligible)
select '00000000-0000-4000-8000-0000000045f1', u, p, true
  from (values ('00000000-0000-4000-8000-0000000045a1'::uuid, 1), ('00000000-0000-4000-8000-0000000045b1'::uuid, 2),
               ('00000000-0000-4000-8000-0000000045c1'::uuid, 3), ('00000000-0000-4000-8000-0000000045d1'::uuid, 4)) v(u, p)
on conflict (club_id, user_id) do update set position = excluded.position, eligible = true;

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
-- Monday of this week, club time.
create function pg_temp.ws() returns date language sql as $$
  select public.club_week_start('00000000-0000-4000-8000-0000000045f1', now())
$$;
-- "a:0-1:day b:2-3:day", days counted from four Mondays ago.
create function pg_temp.turns() returns text language sql as $$
  select string_agg(left(u.email, 1) || ':' || (a.starts_on - (pg_temp.ws() - 28)) || '-'
                    || (a.ends_on - (pg_temp.ws() - 28)) || ':' || a.unit, ' ' order by a.starts_on)
    from public.organizer_assignments a join public.profiles u on u.id = a.user_id
   where a.club_id = '00000000-0000-4000-8000-0000000045f1'
$$;
create function pg_temp.at(p_day date) returns timestamptz language sql as $$
  select (p_day + time '19:00') at time zone 'Europe/Vilnius'
$$;
create function pg_temp.event(p_id uuid, p_at timestamptz, p_org uuid) returns void language sql as $$
  insert into public.events (id, club_id, request_id, week_start, category, title, starts_at, ends_at, organizer_id, created_by)
  values (p_id, '00000000-0000-4000-8000-0000000045f1', gen_random_uuid(),
          public.club_week_start('00000000-0000-4000-8000-0000000045f1', p_at), 'weekly', 'Bowling',
          p_at, p_at + interval '2 hours', p_org, p_org);
$$;
create function pg_temp.board() returns text language sql as $$
  select string_agg(left(u.email, 1) || ':' || l.points, ' ' order by l.rank, u.email)
    from public.club_leaderboard('00000000-0000-4000-8000-0000000045f1', 'all') l
    join public.profiles u on u.id = l.user_id
$$;

-- Setting: admins only, within limits.
select pg_temp.login('00000000-0000-4000-8000-0000000045b1');
select throws_ok($$ select public.set_turn_length('00000000-0000-4000-8000-0000000045f1', 'day', 2) $$,
  '42501', null, 'members can''t change the turn length');
select pg_temp.login('00000000-0000-4000-8000-0000000045a1');
select throws_ok($$ select public.set_turn_length('00000000-0000-4000-8000-0000000045f1', 'day', 7) $$,
  '22023', null, 'day turns are 1 to 6 days');
select throws_ok($$ select public.set_turn_length('00000000-0000-4000-8000-0000000045f1', 'week', 25) $$,
  '22023', null, 'week turns are 1 to 24 weeks');
select lives_ok($$ select public.set_turn_length('00000000-0000-4000-8000-0000000045f1', 'day', 2) $$,
  'an admin sets 2-day turns');
reset role;

-- 2-day turns, then 3-week turns from the next turn on.
select public.ensure_turn('00000000-0000-4000-8000-0000000045f1', pg_temp.ws() - 28);
select public.ensure_turn('00000000-0000-4000-8000-0000000045f1', pg_temp.ws() - 25);
select is(pg_temp.turns(), 'a:0-1:day b:2-3:day', 'day turns follow each other in rotation order');
update public.club_settings set turn_unit = 'week', turn_length = 3
 where club_id = '00000000-0000-4000-8000-0000000045f1';
select public.ensure_turn('00000000-0000-4000-8000-0000000045f1', pg_temp.ws() - 24);
select public.ensure_turn('00000000-0000-4000-8000-0000000045f1', pg_temp.ws() - 14);
select public.ensure_turn('00000000-0000-4000-8000-0000000045f1', pg_temp.ws() - 7);
select public.ensure_turn('00000000-0000-4000-8000-0000000045f1', pg_temp.ws());
select is(pg_temp.turns(), 'a:0-1:day b:2-3:day c:4-20:week d:21-41:week',
  'the new length starts with the next turn; week turns end on a Sunday and can span weeks');

-- A's day turn had a meet (B and C came); B's day turn had none; C's 3-week turn had none.
select pg_temp.event('00000000-0000-4000-8000-0000000045e1', pg_temp.at(pg_temp.ws() - 27), '00000000-0000-4000-8000-0000000045a1');
insert into public.event_checkins (event_id, user_id, club_id) values
  ('00000000-0000-4000-8000-0000000045e1', '00000000-0000-4000-8000-0000000045b1', '00000000-0000-4000-8000-0000000045f1'),
  ('00000000-0000-4000-8000-0000000045e1', '00000000-0000-4000-8000-0000000045c1', '00000000-0000-4000-8000-0000000045f1');
select public.run_score_jobs('00000000-0000-4000-8000-0000000045f1', now());

select is((select points from public.points_ledger where event_id = '00000000-0000-4000-8000-0000000045e1'
            and user_id = '00000000-0000-4000-8000-0000000045b1'), 5, 'attending during a day turn: +5');
select is((select string_agg(kind || ':' || coalesce(points, 20), ',') from public.points_ledger
            where user_id = '00000000-0000-4000-8000-0000000045a1' and source = 'auto'), 'organized:10',
  'organizing during a day turn: +10');
select is((select count(*)::int from public.points_ledger
            where user_id = '00000000-0000-4000-8000-0000000045b1' and kind in ('organized', 'failed')), 0,
  'no meet in a day turn: no penalty');
select is((select count(*)::int from public.points_ledger
            where user_id = '00000000-0000-4000-8000-0000000045c1' and kind = 'failed'
              and assignment_id is not null), 1, 'a 3-week turn without a meet fails once');
select is((select title from public.notifications
            where user_id = '00000000-0000-4000-8000-0000000045c1' and category = 'points' and title like '−20%'),
  '−20: no meet in ' || public.turn_text(pg_temp.ws() - 24, pg_temp.ws() - 8),
  'the failure names the turn''s dates');

select pg_temp.login('00000000-0000-4000-8000-0000000045b1');
select is(pg_temp.board(), 'a:10 b:5 c:0 d:0', 'leaderboard uses each row''s points (never below 0)');

-- D organizes now (3 weeks): events only during the turn. (Internal check: run as D, no role.)
reset role;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-0000000045d1')::text, true);
select ok(public.can_create_event('00000000-0000-4000-8000-0000000045f1', 'weekly', pg_temp.at(pg_temp.ws() + 10)),
  'the organizer creates events in a later week of their turn');
select ok(not public.can_create_event('00000000-0000-4000-8000-0000000045f1', 'weekly', pg_temp.at(pg_temp.ws() + 14)),
  'but not after it');
select pg_temp.login('00000000-0000-4000-8000-0000000045d1');

-- Old app versions pass the week id: it means the turn running this week.
reset role;
select public.ensure_week('00000000-0000-4000-8000-0000000045f1', pg_temp.ws());
select pg_temp.login('00000000-0000-4000-8000-0000000045d1');
select lives_ok($$ select public.request_organizer_replacement(
    (select id from public.weeks where club_id = '00000000-0000-4000-8000-0000000045f1' and week_start = pg_temp.ws()), null) $$,
  'can''t organize, called with a week id');
reset role;
select is((select left(u.email, 1) from public.organizer_offers o join public.profiles u on u.id = o.user_id
            where o.assignment_id = (select id from public.organizer_assignments
                                      where club_id = '00000000-0000-4000-8000-0000000045f1' and starts_on = pg_temp.ws() - 7)),
  'a', 'the next person is asked about that turn');

-- Coming up uses the new length after the running turn.
update public.club_settings set turn_unit = 'day', turn_length = 1
 where club_id = '00000000-0000-4000-8000-0000000045f1';
select pg_temp.login('00000000-0000-4000-8000-0000000045b1');
select is((select week_start::text || ' ' || ends_on::text from public.preview_rotation('00000000-0000-4000-8000-0000000045f1', 1)),
  (pg_temp.ws() + 14)::text || ' ' || (pg_temp.ws() + 14)::text, 'coming up: 1-day turns after the current one');

select * from finish();
rollback;
