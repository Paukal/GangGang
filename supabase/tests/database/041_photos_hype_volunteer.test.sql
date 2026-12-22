-- pgTAP: event photos, tournaments, hype meter, falling behind and "Volunteer to organize".
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(17);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000041a1', 'a@vol.test'),
  ('00000000-0000-4000-8000-0000000041b1', 'b@vol.test'),
  ('00000000-0000-4000-8000-0000000041c1', 'c@vol.test'),
  ('00000000-0000-4000-8000-0000000041d1', 'd@vol.test'),
  ('00000000-0000-4000-8000-0000000041e1', 'e@vol.test');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-0000000041f1', 'Vol Club');
insert into public.club_settings (club_id, scores_since) values ('00000000-0000-4000-8000-0000000041f1', current_date - 60);
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000041f1', '00000000-0000-4000-8000-0000000041a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000041f1', '00000000-0000-4000-8000-0000000041b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000041f1', '00000000-0000-4000-8000-0000000041c1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000041f1', '00000000-0000-4000-8000-0000000041d1', 'member', 'active');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;

-- Keep the past tournament outside the current turn to leave it open to volunteers.
insert into public.events (id, club_id, request_id, week_start, category, title, starts_at, organizer_id, created_by) values
  ('00000000-0000-4000-8000-0000000041e1', '00000000-0000-4000-8000-0000000041f1', gen_random_uuid(),
   public.club_week_start('00000000-0000-4000-8000-0000000041f1', now() - interval '8 days'), 'tournament', 'Darts cup',
   now() - interval '8 days', '00000000-0000-4000-8000-0000000041a1', '00000000-0000-4000-8000-0000000041a1'),
  ('00000000-0000-4000-8000-0000000041e2', '00000000-0000-4000-8000-0000000041f1', gen_random_uuid(),
   public.club_week_start('00000000-0000-4000-8000-0000000041f1', now() + interval '30 days'), 'trip', 'Later',
   now() + interval '30 days', '00000000-0000-4000-8000-0000000041a1', '00000000-0000-4000-8000-0000000041a1');
select is((select category::text from public.events where id = '00000000-0000-4000-8000-0000000041e1'), 'tournament',
  'tournament is an event type');

-- Photos.
insert into storage.objects (bucket_id, name, owner_id) values
  ('event-photos', '00000000-0000-4000-8000-0000000041f1/00000000-0000-4000-8000-0000000041e1/00000000-0000-4000-8000-0000000041b1/1.webp',
   '00000000-0000-4000-8000-0000000041b1');
select pg_temp.login('00000000-0000-4000-8000-0000000041b1');
select lives_ok($$ insert into public.event_photos (club_id, event_id, user_id, path, w, h) values
  ('00000000-0000-4000-8000-0000000041f1', '00000000-0000-4000-8000-0000000041e1', '00000000-0000-4000-8000-0000000041b1',
   '00000000-0000-4000-8000-0000000041f1/00000000-0000-4000-8000-0000000041e1/00000000-0000-4000-8000-0000000041b1/1.webp', 800, 600) $$,
  'a member adds a photo to a past event');
select throws_ok($$ insert into public.event_photos (club_id, event_id, user_id, path) values
  ('00000000-0000-4000-8000-0000000041f1', '00000000-0000-4000-8000-0000000041e2', '00000000-0000-4000-8000-0000000041b1',
   '00000000-0000-4000-8000-0000000041f1/00000000-0000-4000-8000-0000000041e2/00000000-0000-4000-8000-0000000041b1/2.webp') $$,
  'P0001', null, 'not before the event starts');
select throws_ok($$ insert into public.event_photos (club_id, event_id, user_id, path) values
  ('00000000-0000-4000-8000-0000000041f1', '00000000-0000-4000-8000-0000000041e1', '00000000-0000-4000-8000-0000000041c1',
   '00000000-0000-4000-8000-0000000041f1/00000000-0000-4000-8000-0000000041e1/00000000-0000-4000-8000-0000000041c1/3.webp') $$,
  '42501', null, 'not in someone else''s name');
select pg_temp.login('00000000-0000-4000-8000-0000000041c1');
delete from public.event_photos;
select is((select count(*)::int from public.event_photos), 1, 'others can''t delete your photo');
select pg_temp.login('00000000-0000-4000-8000-0000000041e1');
select is((select count(*)::int from public.event_photos), 0, 'non-members don''t see photos');
select pg_temp.login('00000000-0000-4000-8000-0000000041a1');
delete from public.event_photos;
select is((select count(*)::int from public.event_photos), 0, 'an admin can remove a photo');

-- Hype meter.
select pg_temp.login('00000000-0000-4000-8000-0000000041c1');
select is((public.start_out('00000000-0000-4000-8000-0000000041f1', 'out', 'Bar', 60, null, null, 80::smallint)).hype::int,
  80, 'posting with a hype meter');
select throws_ok($$ select public.set_out_hype((select id from public.out_statuses
  where user_id = '00000000-0000-4000-8000-0000000041c1'), 120::smallint) $$, 'P0001', null, 'hype goes up to 100%');

-- Points: A 50, B 30, C 0, D 0 → C and D are behind (lowest, below average).
reset role;
insert into public.points_ledger (club_id, user_id, kind, delta, source, reason) values
  ('00000000-0000-4000-8000-0000000041f1', '00000000-0000-4000-8000-0000000041a1', 'attended', 5, 'admin', 'x'),
  ('00000000-0000-4000-8000-0000000041f1', '00000000-0000-4000-8000-0000000041b1', 'attended', 3, 'admin', 'x');
select ok(public.member_falling_behind('00000000-0000-4000-8000-0000000041f1', '00000000-0000-4000-8000-0000000041c1')
  and not public.member_falling_behind('00000000-0000-4000-8000-0000000041f1', '00000000-0000-4000-8000-0000000041a1'),
  'lowest scores below the average are falling behind');

-- This week: A organizes, no meet yet.
create temp table wk as select (public.ensure_week('00000000-0000-4000-8000-0000000041f1',
  public.club_week_start('00000000-0000-4000-8000-0000000041f1', now()))).id as id;
grant select on wk to authenticated;
insert into public.organizer_assignments (club_id, week_id, user_id, source) values
  ('00000000-0000-4000-8000-0000000041f1', (select id from wk), '00000000-0000-4000-8000-0000000041a1', 'override');

select public.run_volunteer_jobs('00000000-0000-4000-8000-0000000041f1',
  ((select week_start from public.weeks where id = (select id from wk)) + time '10:05') at time zone 'Europe/Vilnius');
select is((select count(*)::int from public.notifications where dedupe_key like 'behind:%'), 2,
  'Monday 10:00: members falling behind are nudged');

-- C volunteers: A gets a card in their private chat.
select pg_temp.login('00000000-0000-4000-8000-0000000041c1');
select is((public.volunteer_state((select id from wk)) ->> 'can_volunteer'), 'true', 'C can volunteer');
create temp table req as select public.volunteer_to_organize((select id from wk)) as id;
grant select on req to authenticated;
reset role;
select is((select m.payload ->> 'status' from public.chat_messages m
            join public.chat_channels ch on ch.id = m.channel_id
           where m.payload ->> 'volunteer_request' = (select id from req)::text and ch.kind = 'direct'),
  'pending', 'the request is posted in the private chat with the organizer');

select pg_temp.login('00000000-0000-4000-8000-0000000041b1');
select throws_ok(format('select public.respond_volunteer_request(%L, true)', (select id from req)), '42501', null,
  'only the organizer (or an admin) answers');

select pg_temp.login('00000000-0000-4000-8000-0000000041a1');
select public.respond_volunteer_request((select id from req), true);
reset role;
select is((select left(p.email, 1) || ':' || a.note from public.organizer_assignments a
             join public.profiles p on p.id = a.user_id where a.week_id = (select id from wk)),
  'c:Volunteered', 'approved: the volunteer organizes this week');
select is((select m.payload ->> 'status' from public.chat_messages m
            where m.payload ->> 'volunteer_request' = (select id from req)::text), 'approved',
  'the chat card shows the answer');

select pg_temp.login('00000000-0000-4000-8000-0000000041c1');
select throws_ok($$ select public.volunteer_to_organize((select id from wk)) $$, 'P0001', null,
  'the organizer can''t volunteer for their own week');

select * from finish();
rollback;
