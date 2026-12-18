-- pgTAP: Phase 5 hardening. Last admin, avatar folder, schedule validation.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(11);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000008a1', 'a@hard.test', '{"full_name":"Ann Admin"}'),
  ('00000000-0000-4000-8000-0000000008b1', 'b@hard.test', '{"full_name":"Bob B"}');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-00000000c0b1', 'Hard Club');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-00000000c0b1');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-00000000c0b1', '00000000-0000-4000-8000-0000000008a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-00000000c0b1', '00000000-0000-4000-8000-0000000008b1', 'member', 'active');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;

-- ---------------------------------------------------------------- last admin
select pg_temp.login('00000000-0000-4000-8000-0000000008a1');
select throws_ok($$ update public.club_members set role = 'member'
                     where user_id = '00000000-0000-4000-8000-0000000008a1' $$,
  '42501', null, 'roles cannot be changed through the API');
select throws_ok($$ update public.club_members set status = 'paused'
                     where user_id = '00000000-0000-4000-8000-0000000008a1' $$,
  'P0001', null, 'the only admin cannot pause themselves');
select throws_ok($$ update public.club_members set status = 'former'
                     where user_id = '00000000-0000-4000-8000-0000000008a1' $$,
  'P0001', null, 'the only admin cannot remove themselves');

-- A second admin can only be made in SQL (as the database owner).
reset role;
update public.club_members set role = 'admin' where user_id = '00000000-0000-4000-8000-0000000008b1';
select pg_temp.login('00000000-0000-4000-8000-0000000008a1');
select lives_ok($$ update public.club_members set status = 'paused'
                    where user_id = '00000000-0000-4000-8000-0000000008a1' $$,
  'with another admin, an admin can pause themselves');
reset role;
update public.club_members set role = 'member', status = 'active' where user_id = '00000000-0000-4000-8000-0000000008a1';
select pg_temp.login('00000000-0000-4000-8000-0000000008b1');
select throws_ok($$ update public.club_members set status = 'paused'
                     where user_id = '00000000-0000-4000-8000-0000000008b1' $$,
  'P0001', null, 'the new only admin is protected too');
select lives_ok($$ update public.club_members set member_since = '2020-01-01'
                    where user_id = '00000000-0000-4000-8000-0000000008b1' $$,
  'other membership edits still work');

-- ---------------------------------------------------------------- avatar folder
select pg_temp.login('00000000-0000-4000-8000-0000000008a1');
select lives_ok($$ update public.profiles set avatar_path = '00000000-0000-4000-8000-0000000008a1/1.jpg'
                    where id = '00000000-0000-4000-8000-0000000008a1' $$,
  'avatar in own folder is accepted');
select throws_ok($$ update public.profiles set avatar_path = '00000000-0000-4000-8000-0000000008b1/1.jpg'
                     where id = '00000000-0000-4000-8000-0000000008a1' $$,
  '23514', null, 'avatar pointing at someone else''s folder is refused');

-- ---------------------------------------------------------------- schedule
select pg_temp.login('00000000-0000-4000-8000-0000000008b1');
select throws_ok($$ update public.club_settings set schedule = '{"availability_open": {"dow": 1, "time": "00:00"}}'
                     where club_id = '00000000-0000-4000-8000-00000000c0b1' $$,
  '23514', null, 'incomplete schedule is refused');
select throws_ok($$ update public.club_settings
                       set schedule = jsonb_set(schedule, '{availability_deadline}', '{"dow": 1, "time": "25:00"}')
                     where club_id = '00000000-0000-4000-8000-00000000c0b1' $$,
  '23514', null, 'invalid time is refused');
select lives_ok($$ update public.club_settings
                      set schedule = jsonb_set(schedule, '{availability_deadline}', '{"dow": 3, "time": "21:30"}')
                    where club_id = '00000000-0000-4000-8000-00000000c0b1' $$,
  'a valid schedule change is accepted');

reset role;
select * from finish();
rollback;
