-- Event map spots and automatic check-in.
-- An event can have a spot on the map (lat/lng, set by whoever can edit it). While an event
-- with a spot is on, the app checks where you are when it's opened and calls auto_check_in;
-- within ~150 m you're checked in. A web app can't watch location in the background, so a
-- reminder goes to the people going 10 minutes after the start: "At <event>? Open to check in".

-- ------------------------------------------------------------------ spots

alter table public.events
  add column lat double precision,
  add column lng double precision,
  add constraint events_spot_check check (
    (lat is null) = (lng is null)
    and (lat is null or (lat between -90 and 90 and lng between -180 and 180)));

create or replace function public.set_event_spot(p_event_id uuid, p_lat double precision, p_lng double precision)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event public.events;
begin
  select * into v_event from public.events where id = p_event_id for update;
  if v_event.id is null or not coalesce(public.can_manage_event(v_event), false) then
    raise exception 'You can''t edit this event' using errcode = '42501';
  end if;
  if (p_lat is null) <> (p_lng is null)
     or (p_lat is not null and (p_lat not between -90 and 90 or p_lng not between -180 and 180)) then
    raise exception 'That spot isn''t on the map' using errcode = 'P0001';
  end if;
  update public.events set lat = p_lat, lng = p_lng where id = v_event.id;
end;
$$;

-- ------------------------------------------------------------------ automatic check-in

alter table public.event_checkins drop constraint event_checkins_source_check;
alter table public.event_checkins add constraint event_checkins_source_check
  check (source = any (array['self', 'organizer', 'auto']));

/** Metres between two points (haversine). */
create or replace function public.distance_m(
  p_lat1 double precision, p_lng1 double precision, p_lat2 double precision, p_lng2 double precision)
returns double precision
language sql
immutable
set search_path = ''
as $$
  select 2 * 6371000 * asin(sqrt(
    power(sin(radians(p_lat2 - p_lat1) / 2), 2)
    + cos(radians(p_lat1)) * cos(radians(p_lat2)) * power(sin(radians(p_lng2 - p_lng1) / 2), 2)));
$$;

/** Checks you in to every event that's on right now near where you are. Returns the ones it did. */
create or replace function public.auto_check_in(
  p_lat double precision, p_lng double precision, p_accuracy double precision default null)
returns table (event_id uuid, title text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid    uuid := (select auth.uid());
  -- A blurry fix gets some slack, but never more than 150 m extra.
  v_radius double precision := 150 + least(greatest(coalesce(p_accuracy, 0), 0), 150);
begin
  if v_uid is null then
    raise exception 'Sign in first' using errcode = '42501';
  end if;
  if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
    raise exception 'That location isn''t on the map' using errcode = 'P0001';
  end if;

  return query
  insert into public.event_checkins (event_id, user_id, club_id, source)
  select e.id, v_uid, e.club_id, 'auto'
    from public.events e
    join public.club_members m
      on m.club_id = e.club_id and m.user_id = v_uid and m.status in ('active', 'paused')
   where e.status = 'scheduled'
     and e.lat is not null
     and e.attendance_confirmed_at is null and e.attendance_settled_at is null
     and now() >= e.starts_at - interval '15 minutes'
     and now() <= public.event_end(e)
     and public.distance_m(e.lat, e.lng, p_lat, p_lng) <= v_radius
  on conflict on constraint event_checkins_pkey do nothing
  returning event_checkins.event_id,
            (select e2.title from public.events e2 where e2.id = event_checkins.event_id);
end;
$$;

/** Events on now (or starting within 15 min) with a spot where you're not checked in yet. */
create or replace function public.auto_check_in_pending()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.events e
      join public.club_members m
        on m.club_id = e.club_id and m.user_id = (select auth.uid()) and m.status in ('active', 'paused')
     where e.status = 'scheduled'
       and e.lat is not null
       and e.attendance_confirmed_at is null and e.attendance_settled_at is null
       and now() >= e.starts_at - interval '15 minutes'
       and now() <= public.event_end(e)
       and not exists (select 1 from public.event_checkins c
                        where c.event_id = e.id and c.user_id = (select auth.uid())));
$$;

-- ------------------------------------------------------------------ reminder

/** 10 minutes after an event with a spot starts: nudge the people going to open the app. */
create or replace function public.send_checkin_reminders(p_now timestamptz default now())
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event public.events;
  v_users uuid[];
  v_sent  integer := 0;
begin
  for v_event in
    select e.* from public.events e
     where e.status = 'scheduled'
       and e.lat is not null
       and e.attendance_confirmed_at is null and e.attendance_settled_at is null
       and p_now >= e.starts_at + interval '10 minutes'
       and p_now < least(public.event_end(e), e.starts_at + interval '2 hours')
  loop
    if not public.claim_job(v_event.club_id, 'checkin_reminder', v_event.id::text) then
      continue;
    end if;
    select array_agg(distinct u.user_id) into v_users
      from (
        select v_event.organizer_id as user_id
        union
        select a.user_id from public.event_attendance a
         where a.event_id = v_event.id and a.rsvp = 'attending'
      ) u
      join public.club_members m
        on m.club_id = v_event.club_id and m.user_id = u.user_id and m.status = 'active'
     where u.user_id is not null
       and not exists (select 1 from public.event_checkins c
                        where c.event_id = v_event.id and c.user_id = u.user_id);
    if coalesce(array_length(v_users, 1), 0) = 0 then
      continue;
    end if;
    perform public.enqueue_notifications(
      v_event.club_id, v_users, 'event_reminder',
      '📍 At ' || v_event.title || '?',
      'Open GangGang there and you''re checked in automatically.',
      '/events/' || v_event.id, 'checkin_reminder:' || v_event.id);
    v_sent := v_sent + 1;
  end loop;
  return v_sent;
end;
$$;

select cron.schedule('ganggang-checkin-reminders', '*/5 * * * *', 'select public.send_checkin_reminders()');

-- ------------------------------------------------------------------ privileges

revoke all on function public.set_event_spot(uuid, double precision, double precision) from public, anon;
revoke all on function public.distance_m(double precision, double precision, double precision, double precision) from public, anon, authenticated;
revoke all on function public.auto_check_in(double precision, double precision, double precision) from public, anon;
revoke all on function public.auto_check_in_pending() from public, anon;
revoke all on function public.send_checkin_reminders(timestamptz) from public, anon, authenticated;
grant execute on function public.set_event_spot(uuid, double precision, double precision) to authenticated;
grant execute on function public.auto_check_in(double precision, double precision, double precision) to authenticated;
grant execute on function public.auto_check_in_pending() to authenticated;
