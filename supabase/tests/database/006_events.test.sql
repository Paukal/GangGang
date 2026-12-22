-- pgTAP: events, RSVPs, pinned events, event notifications and reminders.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(33);

-- Club: B (member, first in rotation → organizer), A (admin), C (member), D (paused).
-- E belongs to another club.
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000006b1', 'b@ev.test'),
  ('00000000-0000-4000-8000-0000000006a1', 'a@ev.test'),
  ('00000000-0000-4000-8000-0000000006c1', 'c@ev.test'),
  ('00000000-0000-4000-8000-0000000006d1', 'd@ev.test'),
  ('00000000-0000-4000-8000-0000000006e1', 'e@ev.test');
insert into public.clubs (id, name) values
  ('00000000-0000-4000-8000-00000000a0f1', 'Event Club'),
  ('00000000-0000-4000-8000-00000000a0f9', 'Other Club');
insert into public.club_settings (club_id) values
  ('00000000-0000-4000-8000-00000000a0f1'), ('00000000-0000-4000-8000-00000000a0f9');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-00000000a0f1', '00000000-0000-4000-8000-0000000006b1', 'member', 'active');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-00000000a0f1', '00000000-0000-4000-8000-0000000006a1', 'admin', 'active');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-00000000a0f1', '00000000-0000-4000-8000-0000000006c1', 'member', 'active'),
  ('00000000-0000-4000-8000-00000000a0f1', '00000000-0000-4000-8000-0000000006d1', 'member', 'paused'),
  ('00000000-0000-4000-8000-00000000a0f9', '00000000-0000-4000-8000-0000000006e1', 'admin', 'active');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;

-- B organizes the week containing "soon" (robust even late on a Sunday).
create temp table t (k text primary key, id uuid, at timestamptz);
grant all on t to authenticated;
insert into t (k, at) values ('soon', now() + interval '5 minutes');
insert into t (k, id)
  select 'week', (public.ensure_week('00000000-0000-4000-8000-00000000a0f1',
                   public.club_week_start('00000000-0000-4000-8000-00000000a0f1', (select at from t where k = 'soon')))).id;
select public.assign_organizer((select id from t where k = 'week'));
select is((select user_id from public.organizer_assignments where week_id = (select id from t where k = 'week')),
  '00000000-0000-4000-8000-0000000006b1'::uuid, 'B organizes the week');

-- ---------------------------------------------------------------- create
select pg_temp.login('00000000-0000-4000-8000-0000000006b1');
insert into t (k, id) select 'ev', (public.create_event(
  '00000000-0000-4000-8000-00000000a0f1', '00000000-0000-4000-8000-00000000f001', 'weekly',
  'Bowling', 'Bring socks', (select at from t where k = 'soon'), null, 'Downtown', null, null)).id;
select ok((select id from t where k = 'ev') is not null, 'week organizer creates a weekly event');
select is((select (public.create_event(
  '00000000-0000-4000-8000-00000000a0f1', '00000000-0000-4000-8000-00000000f001', 'weekly',
  'Bowling', 'Bring socks', (select at from t where k = 'soon'), null, 'Downtown', null, null)).id),
  (select id from t where k = 'ev'), 'same request id returns the same event (no duplicate)');
select is((select rsvp::text from public.event_attendance
           where event_id = (select id from t where k = 'ev') and user_id = '00000000-0000-4000-8000-0000000006b1'),
  'attending', 'organizer is attending by default');
select throws_ok($$ select public.create_event('00000000-0000-4000-8000-00000000a0f1', gen_random_uuid(),
  'monthly_table', 'MT', '', now() + interval '1 day', null, '', null, null) $$,
  'P0001', null, 'the Monthly Table category is no longer accepted');
select throws_ok($$ select public.create_event('00000000-0000-4000-8000-00000000a0f1', gen_random_uuid(),
  'weekly', 'Later', '', now() + interval '15 days', null, '', null, null) $$,
  '42501', null, 'organizer cannot create events outside their week');
select throws_ok($$ insert into public.events (club_id, request_id, week_start, title, starts_at)
  values ('00000000-0000-4000-8000-00000000a0f1', gen_random_uuid(), '2026-12-14', 'x', now()) $$,
  '42501', null, 'direct inserts are not allowed');

reset role;
select is((select array_agg(split_part(p.email, '@', 1) order by p.email) from public.notifications n
           join public.profiles p on p.id = n.user_id
           where n.dedupe_key = 'event_created:' || (select id from t where k = 'ev')),
  array['a', 'c'], 'event_created notifies active members except the creator (paused skipped)');

select pg_temp.login('00000000-0000-4000-8000-0000000006c1');
select throws_ok($$ select public.create_event('00000000-0000-4000-8000-00000000a0f1', gen_random_uuid(),
  'weekly', 'Mine', '', now() + interval '1 hour', null, '', null, null) $$,
  '42501', null, 'regular member cannot create events');

select pg_temp.login('00000000-0000-4000-8000-0000000006a1');
insert into t (k, id) select 'big', (public.create_event(
  '00000000-0000-4000-8000-00000000a0f1', gen_random_uuid(), 'other',
  'Summer party', '', now() + interval '40 days', now() + interval '40 days 3 hours', 'Cafe', null,
  '00000000-0000-4000-8000-0000000006c1')).id;
select is((select host_id from public.events where id = (select id from t where k = 'big')),
  null, 'admin creates any event; the old host argument is ignored');
-- Keep this event outside the organizer's week so it doesn't suppress the nudge test.
select lives_ok($$ select public.create_event('00000000-0000-4000-8000-00000000a0f1', gen_random_uuid(),
  'trip', 'Old', '', now() - interval '8 days', null, '', null, null) $$,
  'admins can add events that already happened (members can''t: see 044)');

-- ---------------------------------------------------------------- RSVP
select pg_temp.login('00000000-0000-4000-8000-0000000006c1');
select public.set_rsvp((select id from t where k = 'ev'), 'attending');
select public.set_rsvp((select id from t where k = 'ev'), 'maybe');
select is((select array_agg(rsvp::text) from public.event_attendance
           where event_id = (select id from t where k = 'ev') and user_id = '00000000-0000-4000-8000-0000000006c1'),
  array['maybe'], 'RSVP can be changed; one row per member');
select is((select count(*)::int from public.event_attendance where event_id = (select id from t where k = 'ev')),
  2, 'members see everyone''s RSVPs');

select pg_temp.login('00000000-0000-4000-8000-0000000006e1');
select is((select count(*)::int from public.events where club_id = '00000000-0000-4000-8000-00000000a0f1'),
  0, 'other clubs cannot see events');
select throws_ok($$ select public.set_rsvp((select id from t where k = 'ev'), 'attending') $$,
  '42501', null, 'other clubs cannot RSVP');

-- ---------------------------------------------------------------- update
select pg_temp.login('00000000-0000-4000-8000-0000000006c1');
select throws_ok($$ select public.update_event((select id from t where k = 'ev'), 'weekly', 'Hijack', '',
  (select at from t where k = 'soon'), null, 'Downtown', null, null) $$,
  '42501', null, 'members cannot edit others'' events');

select pg_temp.login('00000000-0000-4000-8000-0000000006b1');
select public.update_event((select id from t where k = 'ev'), 'weekly', 'Bowling night', 'Bring socks',
  (select at from t where k = 'soon'), null, 'Uptown', null, null);
select public.update_event((select id from t where k = 'ev'), 'weekly', 'Bowling night!', 'Bring socks',
  (select at from t where k = 'soon'), null, 'Uptown', null, null);
reset role;
select is((select count(*)::int from public.notifications
           where category = 'event_updated' and dedupe_key like 'event_updated:' || (select id from t where k = 'ev') || ':%'),
  2, 'location change notifies A and C; a title-only edit notifies no one');
select is((select week_start from public.events where id = (select id from t where k = 'ev')),
  public.club_week_start('00000000-0000-4000-8000-00000000a0f1', (select at from t where k = 'soon')),
  'week_start follows the start time');

-- ---------------------------------------------------------------- pinned
select is((select pinned from public.events where id = (select id from t where k = 'big')), false, 'events start unpinned');
select pg_temp.login('00000000-0000-4000-8000-0000000006b1');
select throws_ok($$ select public.set_event_pinned((select id from t where k = 'ev'), true) $$,
  '42501', null, 'the organizer cannot pin, even their own event');
select throws_ok($$ update public.events set pinned = true where id = (select id from t where k = 'ev') $$,
  '42501', null, 'events cannot be pinned with a direct update');
select pg_temp.login('00000000-0000-4000-8000-0000000006e1');
select throws_ok($$ select public.set_event_pinned((select id from t where k = 'big'), true) $$,
  '42501', null, 'admins of other clubs cannot pin');
select pg_temp.login('00000000-0000-4000-8000-0000000006a1');
select ok((public.set_event_pinned((select id from t where k = 'big'), true)).pinned, 'the admin pins an event');
select pg_temp.login('00000000-0000-4000-8000-0000000006c1');
select is((select count(*)::int from public.events where club_id = '00000000-0000-4000-8000-00000000a0f1' and pinned),
  1, 'members see which events are pinned');
select pg_temp.login('00000000-0000-4000-8000-0000000006a1');
select ok(not (public.set_event_pinned((select id from t where k = 'big'), false)).pinned, 'the admin unpins it');

-- ---------------------------------------------------------------- cancel
select pg_temp.login('00000000-0000-4000-8000-0000000006c1');
select throws_ok($$ select public.cancel_event((select id from t where k = 'ev'), 'nope') $$,
  '42501', null, 'members cannot cancel others'' events');
select pg_temp.login('00000000-0000-4000-8000-0000000006b1');
select public.cancel_event((select id from t where k = 'ev'), 'Lanes closed');
select is((select status::text from public.events where id = (select id from t where k = 'ev')),
  'cancelled', 'organizer cancels');
select throws_ok($$ select public.set_rsvp((select id from t where k = 'ev'), 'attending') $$,
  'P0001', null, 'no RSVPs on cancelled events');
reset role;
select is((select count(*)::int from public.notifications where dedupe_key = 'event_cancelled:' || (select id from t where k = 'ev')),
  2, 'cancellation notifies A and C');

-- ---------------------------------------------------------------- scheduler
-- A trip in 20 days, created long ago; C attending, A declined.
select pg_temp.login('00000000-0000-4000-8000-0000000006a1');
insert into t (k, id, at) select 'trip', (public.create_event(
  '00000000-0000-4000-8000-00000000a0f1', gen_random_uuid(), 'trip', 'Hike', '', now() + interval '20 days',
  null, 'Forest', null, null)).id, now() + interval '20 days';
select public.set_rsvp((select id from t where k = 'trip'), 'not_attending');
select pg_temp.login('00000000-0000-4000-8000-0000000006c1');
select public.set_rsvp((select id from t where k = 'trip'), 'attending');
reset role;
update public.events set created_at = now() - interval '7 days'
 where id = (select id from t where k = 'trip');

-- 2 days before: "Are you coming?" only to B (the one who hasn't answered; A organizes).
select public.run_event_jobs('00000000-0000-4000-8000-00000000a0f1', (select at from t where k = 'trip') - interval '40 hours');
select public.run_event_jobs('00000000-0000-4000-8000-00000000a0f1', (select at from t where k = 'trip') - interval '39 hours');
select is((select array_agg(split_part(p.email, '@', 1)) from public.notifications n
           join public.profiles p on p.id = n.user_id
           where n.dedupe_key = 'event_rsvp_nudge:' || (select id from t where k = 'trip')),
  array['b'], '"are you coming?" goes once, only to people who haven''t answered');
-- On the day: "Today" to C (attending), once.
select public.run_event_jobs('00000000-0000-4000-8000-00000000a0f1', (select at from t where k = 'trip') - interval '1 hour');
select public.run_event_jobs('00000000-0000-4000-8000-00000000a0f1', (select at from t where k = 'trip') - interval '30 minutes');
select is((select array_agg(split_part(p.email, '@', 1) || ':' || left(n.title, 6)) from public.notifications n
           join public.profiles p on p.id = n.user_id
           where n.dedupe_key = 'event_day_reminder:' || (select id from t where k = 'trip')),
  array['c:Today:'], '"today" reminder goes once, only to people attending');


-- Organizer nudge: B's week now has no scheduled event (it was cancelled).
select public.run_event_jobs('00000000-0000-4000-8000-00000000a0f1',
  greatest(now(), public.schedule_ts('Europe/Vilnius',
    (select week_start from public.weeks where id = (select id from t where k = 'week')),
    (select schedule -> 'organizer_summary' from public.club_settings where club_id = '00000000-0000-4000-8000-00000000a0f1'))));
select is((select array_agg(user_id) from public.notifications where dedupe_key like 'organizer_event_nudge:%'
           and club_id = '00000000-0000-4000-8000-00000000a0f1'),
  array['00000000-0000-4000-8000-0000000006b1'::uuid], 'organizer is nudged when the week has no event');

select ok(public.run_scheduled_jobs() is not null, 'run_scheduled_jobs runs weekly + event jobs');

select * from finish();
rollback;
