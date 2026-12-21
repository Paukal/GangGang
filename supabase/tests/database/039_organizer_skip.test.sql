-- pgTAP: "Can't organize this week" offers, swapped turns, kept turns and no-penalty weeks.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(18);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000039a1', 'a@skip.test'),
  ('00000000-0000-4000-8000-0000000039b1', 'b@skip.test'),
  ('00000000-0000-4000-8000-0000000039c1', 'c@skip.test'),
  ('00000000-0000-4000-8000-0000000039d1', 'd@skip.test'),
  ('00000000-0000-4000-8000-0000000039e1', 'e@skip.test');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-0000000039f1', 'Skip Club');
insert into public.club_settings (club_id, scores_since) values ('00000000-0000-4000-8000-0000000039f1', current_date - 60);
-- Rotation order follows join order: A, B, C, D, E.
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000039f1', '00000000-0000-4000-8000-0000000039a1', 'admin', 'active');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000039f1', '00000000-0000-4000-8000-0000000039b1', 'member', 'active');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000039f1', '00000000-0000-4000-8000-0000000039c1', 'member', 'active');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000039f1', '00000000-0000-4000-8000-0000000039d1', 'member', 'active');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000039f1', '00000000-0000-4000-8000-0000000039e1', 'member', 'active');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
-- Weeks 1..7 after this one (next week = 1).
create temp table w (n int primary key, id uuid);
grant select on w to authenticated;
insert into w select n, (public.ensure_week('00000000-0000-4000-8000-0000000039f1',
  public.club_week_start('00000000-0000-4000-8000-0000000039f1', now()) + 7 * n)).id
  from generate_series(1, 7) n;
create function pg_temp.wk(p_n int) returns uuid language sql as $$ select id from w where n = p_n $$;
create function pg_temp.organizer(p_n int) returns text language sql as $$
  select left(u.email, 1) from public.organizer_assignments a join auth.users u on u.id = a.user_id
   where a.week_id = pg_temp.wk(p_n)
$$;
create function pg_temp.open_offer() returns text language sql as $$
  select string_agg(left(u.email, 1), ',') from public.organizer_offers o join auth.users u on u.id = o.user_id
   where o.week_id = pg_temp.wk(1) and o.status = 'offered'
$$;

select public.assign_organizer(pg_temp.wk(1));
select is(pg_temp.organizer(1), 'a', 'A organizes week 1');

-- A can't: B (next in the rotation) is asked, not everyone.
select pg_temp.login('00000000-0000-4000-8000-0000000039a1');
select public.request_organizer_replacement(pg_temp.wk(1), 'Away');
reset role;
select is(pg_temp.open_offer(), 'b', 'the next person in the rotation is asked');
select is((select count(*)::int from public.notifications
            where dedupe_key like 'organizer_offer:%' and user_id = '00000000-0000-4000-8000-0000000039b1'),
  1, 'they get a notification');

select pg_temp.login('00000000-0000-4000-8000-0000000039c1');
select throws_ok(format('select public.respond_organizer_offer(%L, true)', pg_temp.wk(1)), 'P0001', null,
  'someone who wasn''t asked can''t answer');
select is((select count(*)::int from public.organizer_offers), 0, 'others don''t see offers');

-- B says no → C is asked; C doesn't answer for a day → D is asked.
select pg_temp.login('00000000-0000-4000-8000-0000000039b1');
select public.respond_organizer_offer(pg_temp.wk(1), false);
reset role;
select is(pg_temp.open_offer(), 'c', 'after a no, the next person is asked');
select public.run_organizer_offer_jobs('00000000-0000-4000-8000-0000000039f1', now() + interval '25 hours');
select is(pg_temp.open_offer(), 'd', 'no answer for 24 hours: the next person is asked');

-- D takes over: D organizes week 1, A takes D's next turn.
select pg_temp.login('00000000-0000-4000-8000-0000000039d1');
select public.respond_organizer_offer(pg_temp.wk(1), true);
reset role;
select is(pg_temp.organizer(1), 'd', 'whoever takes over organizes the week');
select is((select status from public.organizer_offers where week_id = pg_temp.wk(1)
            and user_id = '00000000-0000-4000-8000-0000000039d1'), 'accepted', 'the offer is closed');

select public.assign_organizer(pg_temp.wk(2));
select public.assign_organizer(pg_temp.wk(3));
select public.assign_organizer(pg_temp.wk(4));
select public.assign_organizer(pg_temp.wk(5));
select is(pg_temp.organizer(2) || pg_temp.organizer(3) || pg_temp.organizer(4) || pg_temp.organizer(5), 'bcae',
  'the rotation goes on; A takes D''s turn (swap)');

-- Week 5: E is free only on Monday, when just 2 others are free → no meet is not E's fault.
insert into public.weekly_availability (week_id, user_id, day, state) values
  (pg_temp.wk(5), '00000000-0000-4000-8000-0000000039e1', 1, 'available'),
  (pg_temp.wk(5), '00000000-0000-4000-8000-0000000039e1', 2, 'unavailable'),
  (pg_temp.wk(5), '00000000-0000-4000-8000-0000000039a1', 1, 'available'),
  (pg_temp.wk(5), '00000000-0000-4000-8000-0000000039b1', 1, 'available'),
  (pg_temp.wk(5), '00000000-0000-4000-8000-0000000039c1', 1, 'maybe'),
  (pg_temp.wk(5), '00000000-0000-4000-8000-0000000039c1', 2, 'available'),
  (pg_temp.wk(5), '00000000-0000-4000-8000-0000000039d1', 2, 'available');
select ok(public.organizer_excused(pg_temp.wk(5)), 'fewer than 3 others free on the organizer''s days: excused');
select ok(not public.organizer_excused(pg_temp.wk(4)), 'no availability filled in: not excused');

select public.assign_organizer(pg_temp.wk(6));
select is(pg_temp.organizer(6), 'e', 'excused and no meet: the organizer keeps the turn');
select public.assign_organizer(pg_temp.wk(7));
select is(pg_temp.organizer(7), 'a', 'kept only once in a row, then the rotation goes on');

select public.run_score_jobs('00000000-0000-4000-8000-0000000039f1', now() + interval '60 days');
select is((select count(*)::int from public.points_ledger where week_id = pg_temp.wk(5)), 0,
  'no penalty for the excused week');
select is((select kind from public.points_ledger where week_id = pg_temp.wk(2)), 'failed',
  'a week with enough free people and no meet still fails');

-- An admin change isn't a cover: no swap is owed.
update public.organizer_assignments set status = 'replacement_requested', skipped_by = user_id
 where week_id = pg_temp.wk(7);
select pg_temp.login('00000000-0000-4000-8000-0000000039a1');
select public.override_organizer(pg_temp.wk(7), '00000000-0000-4000-8000-0000000039c1');
reset role;
select is((select skipped_by::text from public.organizer_assignments where week_id = pg_temp.wk(7)), null,
  'an admin override clears who couldn''t organize');

-- With a third person free on Monday, it would have counted.
update public.weekly_availability set state = 'available'
 where week_id = pg_temp.wk(5) and user_id = '00000000-0000-4000-8000-0000000039c1' and day = 1;
select ok(not public.organizer_excused(pg_temp.wk(5)), '3 others free: not excused');

select * from finish();
rollback;
