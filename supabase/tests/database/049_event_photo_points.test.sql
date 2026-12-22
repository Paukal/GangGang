-- pgTAP: +5 for a photo of an event you were at, within 48 h of its end; the morning-after reminder.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(10);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000049a1', 'a@ep.test', '{"given_name":"Org"}'),
  ('00000000-0000-4000-8000-0000000049b1', 'b@ep.test', '{"given_name":"Bea"}'),
  ('00000000-0000-4000-8000-0000000049c1', 'c@ep.test', '{"given_name":"Cid"}'),
  ('00000000-0000-4000-8000-0000000049d1', 'd@ep.test', '{"given_name":"Dan"}');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-0000000049f1', 'EP');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-0000000049f1');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000049f1', '00000000-0000-4000-8000-0000000049a1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000049f1', '00000000-0000-4000-8000-0000000049b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000049f1', '00000000-0000-4000-8000-0000000049c1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000049f1', '00000000-0000-4000-8000-0000000049d1', 'member', 'active');
-- Ended 30 hours ago (still inside the 48 h), and an old one ended 3 days ago.
insert into public.events (id, club_id, request_id, week_start, category, title, starts_at, ends_at, organizer_id, created_by) values
  ('00000000-0000-4000-8000-0000000049e1', '00000000-0000-4000-8000-0000000049f1', gen_random_uuid(), date '2026-12-14',
   'weekly', 'Bowling', now() - interval '33 hours', now() - interval '30 hours',
   '00000000-0000-4000-8000-0000000049a1', '00000000-0000-4000-8000-0000000049a1'),
  ('00000000-0000-4000-8000-0000000049e2', '00000000-0000-4000-8000-0000000049f1', gen_random_uuid(), date '2026-12-14',
   'weekly', 'Old hike', now() - interval '75 hours', now() - interval '72 hours',
   '00000000-0000-4000-8000-0000000049a1', '00000000-0000-4000-8000-0000000049a1');
insert into public.event_checkins (event_id, user_id, club_id, source) values
  ('00000000-0000-4000-8000-0000000049e1', '00000000-0000-4000-8000-0000000049b1', '00000000-0000-4000-8000-0000000049f1', 'self'),
  ('00000000-0000-4000-8000-0000000049e2', '00000000-0000-4000-8000-0000000049b1', '00000000-0000-4000-8000-0000000049f1', 'self');
insert into public.event_attendance (event_id, user_id, rsvp) values
  ('00000000-0000-4000-8000-0000000049e1', '00000000-0000-4000-8000-0000000049d1', 'attending');

create function pg_temp.photo_pts(p_user uuid, p_event uuid) returns int language sql as $$
  select coalesce(sum(delta * points), 0)::int from public.points_ledger
   where user_id = p_user and event_id = p_event and kind = 'photo';
$$;
create function pg_temp.add_photo(p_user uuid, p_event uuid, p_name text) returns void language sql as $$
  insert into storage.objects (bucket_id, name, owner_id)
  values ('event-photos', '00000000-0000-4000-8000-0000000049f1/' || p_event || '/' || p_user || '/' || p_name, p_user::text);
  insert into public.event_photos (club_id, event_id, user_id, path, w, h)
  values ('00000000-0000-4000-8000-0000000049f1', p_event, p_user,
          '00000000-0000-4000-8000-0000000049f1/' || p_event || '/' || p_user || '/' || p_name, 10, 10);
$$;

-- Reminder: the morning after has passed, so the organizer, the checked-in and the "going" get it.
select is(public.run_photo_reminders('00000000-0000-4000-8000-0000000049f1'), 1, 'one photo reminder goes out');
select is((select string_agg(n.user_id::text, ',' order by n.user_id) from public.notifications n
            where n.dedupe_key = 'photo_reminder:00000000-0000-4000-8000-0000000049e1'),
  '00000000-0000-4000-8000-0000000049a1,00000000-0000-4000-8000-0000000049b1,00000000-0000-4000-8000-0000000049d1',
  'to the organizer, who checked in and who said they''re going');
select is(public.run_photo_reminders('00000000-0000-4000-8000-0000000049f1'), 0, 'only once per event');

-- Points.
select pg_temp.add_photo('00000000-0000-4000-8000-0000000049b1', '00000000-0000-4000-8000-0000000049e1', 'one.jpg');
select pg_temp.add_photo('00000000-0000-4000-8000-0000000049b1', '00000000-0000-4000-8000-0000000049e1', 'two.jpg');
select is(pg_temp.photo_pts('00000000-0000-4000-8000-0000000049b1', '00000000-0000-4000-8000-0000000049e1'), 5,
  'a photo within 48 h earns +5, once per event');
select pg_temp.add_photo('00000000-0000-4000-8000-0000000049a1', '00000000-0000-4000-8000-0000000049e1', 'org.jpg');
select is(pg_temp.photo_pts('00000000-0000-4000-8000-0000000049a1', '00000000-0000-4000-8000-0000000049e1'), 5,
  'the organizer earns it too');
select pg_temp.add_photo('00000000-0000-4000-8000-0000000049c1', '00000000-0000-4000-8000-0000000049e1', 'cid.jpg');
select is(pg_temp.photo_pts('00000000-0000-4000-8000-0000000049c1', '00000000-0000-4000-8000-0000000049e1'), 0,
  'someone who wasn''t there gets nothing');
insert into public.event_checkins (event_id, user_id, club_id, source) values
  ('00000000-0000-4000-8000-0000000049e1', '00000000-0000-4000-8000-0000000049c1', '00000000-0000-4000-8000-0000000049f1', 'organizer');
select is(pg_temp.photo_pts('00000000-0000-4000-8000-0000000049c1', '00000000-0000-4000-8000-0000000049e1'), 5,
  'until they''re marked as there: the earlier photo then counts');
select pg_temp.add_photo('00000000-0000-4000-8000-0000000049b1', '00000000-0000-4000-8000-0000000049e2', 'late.jpg');
select is(pg_temp.photo_pts('00000000-0000-4000-8000-0000000049b1', '00000000-0000-4000-8000-0000000049e2'), 0,
  'a photo more than 48 h after the end earns nothing');
delete from public.event_photos where path like '%/00000000-0000-4000-8000-0000000049b1/one.jpg';
select is(pg_temp.photo_pts('00000000-0000-4000-8000-0000000049b1', '00000000-0000-4000-8000-0000000049e1'), 5,
  'deleting one of two photos keeps the points');
delete from public.event_photos where path like '%/00000000-0000-4000-8000-0000000049b1/two.jpg';
select is(pg_temp.photo_pts('00000000-0000-4000-8000-0000000049b1', '00000000-0000-4000-8000-0000000049e1'), 0,
  'deleting all of them takes the points back');

select * from finish();
rollback;
