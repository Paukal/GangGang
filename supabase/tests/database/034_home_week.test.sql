-- pgTAP: home_week, the one-request Home screen.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(9);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000034a1', 'a@home.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000034b1', 'b@home.test', '{"given_name":"Bob"}'),
  ('00000000-0000-4000-8000-0000000034e1', 'e@home.test', '{"given_name":"Eve"}');
insert into public.clubs (id, name) values
  ('00000000-0000-4000-8000-0000000034f1', 'Home Club'),
  ('00000000-0000-4000-8000-0000000034f9', 'Other Club');
insert into public.club_settings (club_id) values
  ('00000000-0000-4000-8000-0000000034f1'), ('00000000-0000-4000-8000-0000000034f9');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000034f1', '00000000-0000-4000-8000-0000000034a1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000034f1', '00000000-0000-4000-8000-0000000034b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000034f9', '00000000-0000-4000-8000-0000000034e1', 'admin', 'active');

-- Ann: the week gets created, nothing answered yet.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000034a1","role":"authenticated"}', true);

select is(
  (public.home_week('00000000-0000-4000-8000-0000000034f1') -> 'week' ->> 'week_start')::date,
  public.club_week_start('00000000-0000-4000-8000-0000000034f1', now()),
  'creates and returns the current week');
select is((public.home_week('00000000-0000-4000-8000-0000000034f1') ->> 'submitted')::boolean, false,
  'not answered yet');
select is(public.home_week('00000000-0000-4000-8000-0000000034f1') -> 'organizer' ->> 'status', 'assigned',
  'the rotation assigned an organizer');

reset role;
-- Ann answers; Bob shares a mood, Ann hides hers; Bob is the organizer.
insert into public.weekly_availability (week_id, user_id, day, state)
select w.id, '00000000-0000-4000-8000-0000000034a1', 1, 'available'
from public.weeks w where w.club_id = '00000000-0000-4000-8000-0000000034f1';
insert into public.weekly_moods (week_id, user_id, score, comment, is_visible)
select w.id, u.id, 3, u.c, u.v
from public.weeks w, (values
  ('00000000-0000-4000-8000-0000000034a1'::uuid, 'mine', false),
  ('00000000-0000-4000-8000-0000000034b1'::uuid, 'bobs', true)) as u(id, c, v)
where w.club_id = '00000000-0000-4000-8000-0000000034f1';
update public.organizer_assignments set user_id = '00000000-0000-4000-8000-0000000034b1'
where club_id = '00000000-0000-4000-8000-0000000034f1';

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000034a1","role":"authenticated"}', true);
select is((public.home_week('00000000-0000-4000-8000-0000000034f1') ->> 'submitted')::boolean, true,
  'answered');
select is(public.home_week('00000000-0000-4000-8000-0000000034f1') -> 'organizer' -> 'profile' ->> 'first_name',
  'Bob', 'organizer with their profile');
select is(jsonb_array_length(public.home_week('00000000-0000-4000-8000-0000000034f1') -> 'moods'), 2,
  'my own hidden mood plus shared ones');

-- Bob doesn't see Ann's hidden mood.
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000034b1","role":"authenticated"}', true);
select is(
  (select array_agg(m ->> 'comment') from jsonb_array_elements(public.home_week('00000000-0000-4000-8000-0000000034f1') -> 'moods') m),
  array['bobs'], 'hidden moods stay hidden');
select is((public.home_week('00000000-0000-4000-8000-0000000034f1') ->> 'submitted')::boolean, false,
  'submitted is per person');

-- Someone from another club gets nothing.
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000034e1","role":"authenticated"}', true);
select throws_ok($$ select public.home_week('00000000-0000-4000-8000-0000000034f1') $$, null, null,
  'other clubs are refused');

select * from finish();
rollback;
