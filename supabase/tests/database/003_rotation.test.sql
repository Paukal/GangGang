-- pgTAP: organizer rotation, overrides, replacement flow.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(15);

-- Club with members A (admin), B, C, D (paused). Rotation order follows insert order.
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000003a1', 'a@rot.test'),
  ('00000000-0000-4000-8000-0000000003b1', 'b@rot.test'),
  ('00000000-0000-4000-8000-0000000003c1', 'c@rot.test'),
  ('00000000-0000-4000-8000-0000000003d1', 'd@rot.test');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-00000000a0b1', 'Rot Club');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-00000000a0b1');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-00000000a0b1', '00000000-0000-4000-8000-0000000003a1', 'admin', 'active');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-00000000a0b1', '00000000-0000-4000-8000-0000000003b1', 'member', 'active');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-00000000a0b1', '00000000-0000-4000-8000-0000000003c1', 'member', 'active');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-00000000a0b1', '00000000-0000-4000-8000-0000000003d1', 'member', 'paused');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
-- Assigns the organizer for the week starting at p_ws and returns their email prefix.
create function pg_temp.assign(p_ws date) returns text language sql as $$
  select split_part(p.email, '@', 1)
  from (select public.assign_organizer(
          (public.ensure_week('00000000-0000-4000-8000-00000000a0b1', p_ws)).id) as a) x
  join public.profiles p on p.id = (x.a).user_id;
$$;

select is((select count(*)::int from public.organizer_rotation where club_id = '00000000-0000-4000-8000-00000000a0b1'),
  4, 'active and paused members join the rotation automatically');

select is(pg_temp.assign('2026-11-02'), 'a', 'week 1: first in rotation');
select is(pg_temp.assign('2026-11-09'), 'b', 'week 2: next');
select is(pg_temp.assign('2026-11-16'), 'c', 'week 3: next');
select is(pg_temp.assign('2026-11-23'), 'a', 'week 4: paused member skipped, wraps around');
select is(pg_temp.assign('2026-11-23'), 'a', 'assign_organizer is idempotent');
select is((select count(*)::int from public.organizer_assignments a join public.weeks w on w.id = a.week_id
           where w.week_start = '2026-11-23' and w.club_id = '00000000-0000-4000-8000-00000000a0b1'),
  1, 'no duplicate assignment for a week');

update public.organizer_rotation set eligible = false
 where user_id = '00000000-0000-4000-8000-0000000003b1';
select is(pg_temp.assign('2026-11-30'), 'c', 'ineligible member skipped');
update public.organizer_rotation set eligible = true
 where user_id = '00000000-0000-4000-8000-0000000003b1';

-- Current week (open) for override / replacement flows.
create temp table cur as
  select (public.ensure_week('00000000-0000-4000-8000-00000000a0b1',
          public.club_week_start('00000000-0000-4000-8000-00000000a0b1'))).id as week_id;
grant select on cur to authenticated;
select public.assign_organizer((select week_id from cur)); -- rotation picks A (after C)

-- Member cannot override; admin can.
select pg_temp.login('00000000-0000-4000-8000-0000000003b1');
select throws_ok(
  $$ select public.override_organizer((select week_id from cur), '00000000-0000-4000-8000-0000000003b1') $$,
  '42501', null, 'member cannot override organizer'
);
select pg_temp.login('00000000-0000-4000-8000-0000000003a1');
select is((public.override_organizer((select week_id from cur), '00000000-0000-4000-8000-0000000003c1')).source::text,
  'override', 'admin overrides organizer');

-- Replacement flow: C requests, B takes over.
select pg_temp.login('00000000-0000-4000-8000-0000000003b1');
select throws_ok($$ select public.request_organizer_replacement((select week_id from cur)) $$,
  'P0001', null, 'only the organizer can request a replacement');
select pg_temp.login('00000000-0000-4000-8000-0000000003c1');
select is((public.request_organizer_replacement((select week_id from cur), 'Travelling')).status::text,
  'replacement_requested', 'organizer requests replacement');
select pg_temp.login('00000000-0000-4000-8000-0000000003b1');
select is(
  (select split_part(p.email, '@', 1)
     from (select public.take_over_organizer((select week_id from cur)) as t) x
     join public.profiles p on p.id = (x.t).user_id),
  'b', 'another member takes over');
reset role;

-- The pointer stays after A (the rotation pick), so B is next, but C couldn't organize and B
-- covered, so C takes B's turn (swap).
select is(pg_temp.assign(public.club_week_start('00000000-0000-4000-8000-00000000a0b1') + 7), 'c',
  'overrides don''t move the rotation pointer; the one who couldn''t takes the cover''s turn');

select is(
  (select count(*)::int from public.notifications
    where category = 'organizer_replacement' and club_id = '00000000-0000-4000-8000-00000000a0b1'),
  2, 'replacement request asks the next person; takeover notifies requester');

select * from finish();
rollback;
