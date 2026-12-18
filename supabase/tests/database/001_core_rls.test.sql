-- pgTAP: core membership & profile authorization. Run with `npm run db:test`.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(16);

-- ---------------------------------------------------------------------------
-- Fixtures (as superuser). Two clubs so cross-club isolation is tested.
-- ---------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000000a1', 'admin@test.local'),
  ('00000000-0000-4000-8000-0000000000b1', 'member@test.local'),
  ('00000000-0000-4000-8000-0000000000c1', 'outsider@test.local'),
  ('00000000-0000-4000-8000-0000000000d1', 'invited@test.local'),
  ('00000000-0000-4000-8000-0000000000e1', 'former@test.local');

insert into public.clubs (id, name) values
  ('00000000-0000-4000-8000-00000000c1b1', 'Club One'),
  ('00000000-0000-4000-8000-00000000c1b2', 'Club Two');

insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-00000000c1b1', '00000000-0000-4000-8000-0000000000a1', 'admin',  'active'),
  ('00000000-0000-4000-8000-00000000c1b1', '00000000-0000-4000-8000-0000000000b1', 'member', 'active'),
  ('00000000-0000-4000-8000-00000000c1b1', '00000000-0000-4000-8000-0000000000d1', 'member', 'invited'),
  ('00000000-0000-4000-8000-00000000c1b1', '00000000-0000-4000-8000-0000000000e1', 'member', 'former'),
  ('00000000-0000-4000-8000-00000000c1b2', '00000000-0000-4000-8000-0000000000c1', 'admin',  'active');

select is(
  (select count(*)::int from public.profiles where email like '%@test.local'), 5,
  'auth.users insert trigger creates profiles'
);

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;

-- ---------------------------------------------------------------------------
-- Member
-- ---------------------------------------------------------------------------
select pg_temp.login('00000000-0000-4000-8000-0000000000b1');

select is((select count(*)::int from public.clubs), 1, 'member sees only their own club');
select is((select count(*)::int from public.club_members), 4, 'member sees own club roster (incl. invited/former)');
select is(
  (select count(*)::int from public.profiles where id = '00000000-0000-4000-8000-0000000000c1'), 0,
  'member cannot see profile of another club''s user'
);
select is(
  (select count(*)::int from public.profiles where id = '00000000-0000-4000-8000-0000000000e1'), 1,
  'member can see former member profile (history)'
);

update public.profiles set first_name = 'Hacked' where id = '00000000-0000-4000-8000-0000000000a1';
update public.club_members set role = 'admin' where user_id = '00000000-0000-4000-8000-0000000000b1';
update public.profiles set first_name = 'Me' where id = '00000000-0000-4000-8000-0000000000b1';

select throws_ok(
  $$ update public.profiles set email = 'x@x.lt' where id = '00000000-0000-4000-8000-0000000000b1' $$,
  '42501', null, 'member cannot change profile email column'
);
select throws_ok(
  $$ insert into public.club_members (club_id, user_id) values ('00000000-0000-4000-8000-00000000c1b1', '00000000-0000-4000-8000-0000000000c1') $$,
  '42501', null, 'member cannot insert memberships'
);
select throws_ok(
  $$ select public.bootstrap_club('Evil', 'member@test.local') $$,
  '42501', null, 'authenticated users cannot call bootstrap_club'
);

reset role;
select is((select first_name from public.profiles where id = '00000000-0000-4000-8000-0000000000a1'), '',
  'member cannot update someone else''s profile');
select is((select role::text from public.club_members where user_id = '00000000-0000-4000-8000-0000000000b1'), 'member',
  'member cannot promote themselves');
select is((select first_name from public.profiles where id = '00000000-0000-4000-8000-0000000000b1'), 'Me',
  'member can update own profile');

-- ---------------------------------------------------------------------------
-- Invited / former users
-- ---------------------------------------------------------------------------
select pg_temp.login('00000000-0000-4000-8000-0000000000e1');
select is((select count(*)::int from public.clubs), 0, 'former member cannot read club');

select pg_temp.login('00000000-0000-4000-8000-0000000000d1');
select public.accept_invitation();
reset role;
select is((select status::text from public.club_members where user_id = '00000000-0000-4000-8000-0000000000d1'), 'active',
  'accept_invitation activates invited membership');

-- ---------------------------------------------------------------------------
-- Admin
-- ---------------------------------------------------------------------------
select pg_temp.login('00000000-0000-4000-8000-0000000000a1');
update public.club_members set status = 'paused' where user_id = '00000000-0000-4000-8000-0000000000b1';
select throws_ok(
  $$ update public.club_members set role = 'member' where user_id = '00000000-0000-4000-8000-0000000000a1' $$,
  'P0001', null, 'last active admin cannot demote themselves'
);
reset role;
select is((select status::text from public.club_members where user_id = '00000000-0000-4000-8000-0000000000b1'), 'paused',
  'admin can change member status');

-- ---------------------------------------------------------------------------
-- Anonymous
-- ---------------------------------------------------------------------------
set local role anon;
select throws_ok($$ select * from public.profiles $$, '42501', null, 'anon has no access to profiles');
reset role;

select * from finish();
rollback;
