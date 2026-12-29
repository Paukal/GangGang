-- pgTAP: event map spots, automatic check-in near the spot and the check-in reminder.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(17);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000057a1', 'a@spot.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000057b1', 'b@spot.test', '{"given_name":"Bob"}'),
  ('00000000-0000-4000-8000-0000000057c1', 'c@spot.test', '{"given_name":"Cat"}'),
  ('00000000-0000-4000-8000-0000000057d1', 'd@spot.test', '{"given_name":"Dan"}');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-0000000057f1', 'Spot Club');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-0000000057f1');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000057f1', '00000000-0000-4000-8000-0000000057a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000057f1', '00000000-0000-4000-8000-0000000057b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000057f1', '00000000-0000-4000-8000-0000000057c1', 'member', 'active');
-- Dan isn't in the club. Bowling started 20 minutes ago (Bob organizes); Dinner is in 3 hours.
insert into public.events (id, club_id, request_id, week_start, category, title, starts_at, organizer_id) values
  ('00000000-0000-4000-8000-0000000057e1', '00000000-0000-4000-8000-0000000057f1', gen_random_uuid(),
   '2026-12-07', 'weekly', 'Bowling', now() - interval '20 minutes', '00000000-0000-4000-8000-0000000057b1'),
  ('00000000-0000-4000-8000-0000000057e2', '00000000-0000-4000-8000-0000000057f1', gen_random_uuid(),
   '2026-12-07', 'weekly', 'Dinner', now() + interval '3 hours', '00000000-0000-4000-8000-0000000057b1');
insert into public.event_attendance (event_id, user_id, rsvp) values
  ('00000000-0000-4000-8000-0000000057e1', '00000000-0000-4000-8000-0000000057a1', 'attending'),
  ('00000000-0000-4000-8000-0000000057e1', '00000000-0000-4000-8000-0000000057c1', 'attending');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;

-- ------------------------------------------------------------------ setting the spot
select pg_temp.login('00000000-0000-4000-8000-0000000057c1');
select throws_ok($$ select public.set_event_spot('00000000-0000-4000-8000-0000000057e1', 54.6872, 25.2797) $$,
  '42501', 'You can''t edit this event', 'only whoever can edit the event sets its spot');
select pg_temp.login('00000000-0000-4000-8000-0000000057b1');
select throws_ok($$ select public.set_event_spot('00000000-0000-4000-8000-0000000057e1', 95, 25.2797) $$,
  'P0001', 'That spot isn''t on the map', 'the spot must be on the map');
select lives_ok($$ select public.set_event_spot('00000000-0000-4000-8000-0000000057e1', 54.6872, 25.2797) $$,
  'the organizer sets it');
select lives_ok($$ select public.set_event_spot('00000000-0000-4000-8000-0000000057e2', 54.6872, 25.2797) $$,
  'and for the later event too');
select is((select lat::text || ',' || lng::text from public.events where id = '00000000-0000-4000-8000-0000000057e1'),
  '54.6872,25.2797', 'members read the spot');

-- ------------------------------------------------------------------ auto check-in
select pg_temp.login('00000000-0000-4000-8000-0000000057c1');
select ok(public.auto_check_in_pending(), 'Cat has an event on with a spot to check in to');
select is((select count(*)::int from public.auto_check_in(54.6972, 25.2797, 20)), 0, '1.1 km away: not checked in');
select is((select array_agg(title) from public.auto_check_in(54.6881, 25.2797, 20)), array['Bowling'],
  '100 m away: checked in to what''s on now, not the later event');
select is((select source from public.event_checkins
            where event_id = '00000000-0000-4000-8000-0000000057e1' and user_id = '00000000-0000-4000-8000-0000000057c1'),
  'auto', 'marked as an automatic check-in');
select ok(not public.auto_check_in_pending(), 'nothing left to check in to');
select is((select count(*)::int from public.auto_check_in(54.6881, 25.2797, 20)), 0, 'only once');

select pg_temp.login('00000000-0000-4000-8000-0000000057d1');
select is((select count(*)::int from public.auto_check_in(54.6872, 25.2797, 5)), 0, 'not a member: nothing');

-- ------------------------------------------------------------------ reminder
reset role;
select is(public.send_checkin_reminders(now()), 1, 'a reminder goes out 10 minutes after the start');
select is((select array_agg(u.raw_user_meta_data->>'given_name' order by u.raw_user_meta_data->>'given_name')
             from public.notifications n join auth.users u on u.id = n.user_id
            where n.title = '📍 At Bowling?'),
  array['Ann', 'Bob'], 'to the organizer and people going who aren''t checked in yet');
select is(public.send_checkin_reminders(now()), 0, 'only once per event');

-- A blurry fix gets slack: 250 m away with 120 m accuracy still counts.
select pg_temp.login('00000000-0000-4000-8000-0000000057b1');
select is((select count(*)::int from public.auto_check_in(54.69445, 25.2797, 120)), 0, '800 m away: no');
select is((select count(*)::int from public.auto_check_in(54.68945, 25.2797, 120)), 1,
  '250 m away with a blurry fix: yes');

select * from finish();
rollback;
