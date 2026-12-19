-- pgTAP: filling in future weeks. Any future week can be answered (days only; mood waits for the
-- week to start), past weeks are locked, and the Monday push skips people who already answered.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(9);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000029a1', 'a@fut.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000029b1', 'b@fut.test', '{"given_name":"Bob"}'),
  ('00000000-0000-4000-8000-0000000029e1', 'e@fut.test', '{"given_name":"Eve"}');
insert into public.clubs (id, name) values
  ('00000000-0000-4000-8000-0000000029f1', 'Fut Club'), ('00000000-0000-4000-8000-0000000029f9', 'Other');
insert into public.club_settings (club_id) values
  ('00000000-0000-4000-8000-0000000029f1'), ('00000000-0000-4000-8000-0000000029f9');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000029f1', '00000000-0000-4000-8000-0000000029a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000029f1', '00000000-0000-4000-8000-0000000029b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000029f9', '00000000-0000-4000-8000-0000000029e1', 'admin', 'active');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.days(p_state text) returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('day', d, 'state', p_state)) from generate_series(1, 7) d
$$;
grant execute on function pg_temp.days(text) to authenticated;
create function pg_temp.monday(p_weeks int) returns date language sql as $$
  select public.club_week_start('00000000-0000-4000-8000-0000000029f1', now()) + 7 * p_weeks
$$;
grant execute on function pg_temp.monday(int) to authenticated;
create table pg_temp.w (k text primary key, id uuid);
grant all on pg_temp.w to authenticated;

select pg_temp.login('00000000-0000-4000-8000-0000000029b1');
insert into pg_temp.w select 'far', (public.ensure_future_week('00000000-0000-4000-8000-0000000029f1', pg_temp.monday(30))).id;
select ok((select id from pg_temp.w where k = 'far') is not null, 'members open a week far ahead (30 weeks)');
select throws_ok($$ select public.ensure_future_week('00000000-0000-4000-8000-0000000029f1', pg_temp.monday(-1)) $$,
  'P0001', 'Past weeks can''t be created', 'past weeks can''t be created');
select throws_ok($$ select public.ensure_future_week('00000000-0000-4000-8000-0000000029f1', pg_temp.monday(2) + 2) $$,
  '22023', 'Weeks start on Monday', 'weeks start on Monday');

select lives_ok($$ select public.submit_week((select id from pg_temp.w where k = 'far'), pg_temp.days('available'), 4::smallint, 'Future me') $$,
  'a future week can be filled in early');
select is((select count(*)::int from public.weekly_availability where week_id = (select id from pg_temp.w where k = 'far')),
  7, 'all 7 days are saved');
select is((select count(*)::int from public.weekly_moods where week_id = (select id from pg_temp.w where k = 'far')),
  0, 'mood waits until the week starts');

-- Past weeks stay locked.
reset role;
insert into pg_temp.w select 'past', (public.ensure_week('00000000-0000-4000-8000-0000000029f1', pg_temp.monday(-2))).id;
select pg_temp.login('00000000-0000-4000-8000-0000000029b1');
select throws_ok($$ select public.submit_week((select id from pg_temp.w where k = 'past'), pg_temp.days('available')) $$,
  'P0001', 'This week is over', 'past weeks are locked');

select pg_temp.login('00000000-0000-4000-8000-0000000029e1');
select throws_ok($$ select public.ensure_future_week('00000000-0000-4000-8000-0000000029f1', pg_temp.monday(1)) $$,
  '42501', 'Not a member of this club', 'other clubs can''t create weeks');

-- Monday push: Bob answered next week early, so only Ann is asked.
reset role;
insert into pg_temp.w select 'next', (public.ensure_week('00000000-0000-4000-8000-0000000029f1', pg_temp.monday(1))).id;
insert into public.weekly_availability (week_id, user_id, day, state)
select (select id from pg_temp.w where k = 'next'), '00000000-0000-4000-8000-0000000029b1', d, 'available'
  from generate_series(1, 7) d;
select public.run_club_jobs('00000000-0000-4000-8000-0000000029f1',
  (select opens_at + interval '1 minute' from public.weeks where id = (select id from pg_temp.w where k = 'next')));
select is((select string_agg(p.first_name, ',') from public.notifications n join public.profiles p on p.id = n.user_id
            where n.club_id = '00000000-0000-4000-8000-0000000029f1' and n.category = 'availability_open'),
  'Ann', 'the Monday push skips people who already answered');

select * from finish();
rollback;
