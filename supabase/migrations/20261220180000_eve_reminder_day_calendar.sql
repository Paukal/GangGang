-- Day-before event reminder (18:00, notification + in-app list), and saving one day of
-- availability at a time (the availability calendar).

create or replace function public.run_event_jobs(p_club_id uuid, p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tz     text;
  v_sched  jsonb;
  v_ws     date;
  v_week   public.weeks;
  v_asg    public.organizer_assignments;
  v_event  public.events;
  v_users  uuid[];
  v_due    timestamptz;
  v_done   text[] := '{}';
begin
  select c.timezone, s.schedule into v_tz, v_sched
  from public.clubs c join public.club_settings s on s.club_id = c.id where c.id = p_club_id;

  -- 1. "Are you coming?" Skipped for events created less than 2 days ahead (their "new
  --    event" notification is recent enough).
  for v_event in
    select * from public.events e
    where e.club_id = p_club_id and e.status = 'scheduled'
      and e.starts_at > p_now + interval '3 hours' and e.starts_at <= p_now + interval '48 hours'
      and e.created_at <= e.starts_at - interval '48 hours'
  loop
    if public.claim_job(p_club_id, 'event_rsvp_nudge', v_event.id::text) then
      select coalesce(array_agg(u), '{}') into v_users
      from unnest(public.active_member_ids(p_club_id)) u
      where not exists (select 1 from public.event_attendance a where a.event_id = v_event.id and a.user_id = u)
        and u is distinct from v_event.organizer_id and u is distinct from v_event.created_by;
      perform public.enqueue_notifications(
        p_club_id, v_users, 'event_reminder',
        left('Are you coming? ' || v_event.title, 120),
        public.format_event_when(v_event) || coalesce(' · ' || nullif(btrim(v_event.location), ''), '') || '.',
        '/events/' || v_event.id, 'event_rsvp_nudge:' || v_event.id);
      v_done := array_append(v_done, 'event_rsvp_nudge:' || v_event.id);
    end if;
  end loop;

  -- 1b. "Tomorrow": 18:00 the day before, to everyone except those who said they can't come.
  --     Skipped for events created after that time (their "new event" notification is enough).
  for v_event in
    select * from public.events e
    where e.club_id = p_club_id and e.status = 'scheduled'
      and e.starts_at > p_now and e.starts_at <= p_now + interval '48 hours'
      and (e.starts_at at time zone v_tz)::date = (p_now at time zone v_tz)::date + 1
  loop
    v_due := (((v_event.starts_at at time zone v_tz)::date - 1) + time '18:00') at time zone v_tz;
    continue when p_now < v_due or v_event.created_at > v_due;
    if public.claim_job(p_club_id, 'event_eve_reminder', v_event.id::text) then
      select coalesce(array_agg(u), '{}') into v_users
      from unnest(public.active_member_ids(p_club_id)) u
      where not exists (select 1 from public.event_attendance a
                        where a.event_id = v_event.id and a.user_id = u and a.rsvp = 'not_attending');
      perform public.enqueue_notifications(
        p_club_id, v_users, 'event_reminder',
        left('Tomorrow: ' || v_event.title, 120),
        public.format_event_when(v_event) || coalesce(' · ' || nullif(btrim(v_event.location), ''), '') || '.',
        '/events/' || v_event.id, 'event_eve_reminder:' || v_event.id);
      v_done := array_append(v_done, 'event_eve_reminder:' || v_event.id);
    end if;
  end loop;

  -- 2. "Today": 09:00 on the day, or 2 hours before if it starts before 11:00.
  for v_event in
    select * from public.events e
    where e.club_id = p_club_id and e.status = 'scheduled'
      and e.starts_at > p_now and e.starts_at <= p_now + interval '24 hours'
      and e.created_at <= p_now - interval '3 hours'
  loop
    v_due := least(((v_event.starts_at at time zone v_tz)::date + time '09:00') at time zone v_tz,
                   v_event.starts_at - interval '2 hours');
    continue when p_now < v_due;
    if public.claim_job(p_club_id, 'event_day_reminder', v_event.id::text) then
      select coalesce(array_agg(a.user_id), '{}') into v_users
      from public.event_attendance a
      join public.club_members m on m.club_id = p_club_id and m.user_id = a.user_id and m.status = 'active'
      where a.event_id = v_event.id and a.rsvp in ('attending', 'maybe');
      perform public.enqueue_notifications(
        p_club_id, v_users, 'event_reminder',
        left('Today: ' || v_event.title, 120),
        'Starts at ' || to_char(v_event.starts_at at time zone v_tz, 'HH24:MI')
          || coalesce(' · ' || nullif(btrim(v_event.location), ''), '') || '.',
        '/events/' || v_event.id, 'event_day_reminder:' || v_event.id);
      v_done := array_append(v_done, 'event_day_reminder:' || v_event.id);
    end if;
  end loop;

  -- 3. Organizer nudge at summary time when the week has no event yet.
  v_ws := public.club_week_start(p_club_id, p_now);
  select * into v_week from public.weeks where club_id = p_club_id and week_start = v_ws;
  if v_week.id is not null
     and p_now >= public.schedule_ts(v_tz, v_ws, v_sched -> 'organizer_summary')
     and p_now < v_week.closes_at then
    select * into v_asg from public.organizer_assignments where week_id = v_week.id;
    if v_asg.id is not null
       and not exists (select 1 from public.events e
                       where e.club_id = p_club_id and e.week_start = v_ws and e.status = 'scheduled')
       and public.claim_job(p_club_id, 'organizer_event_nudge', v_ws::text) then
      perform public.enqueue_notifications(
        p_club_id, array[v_asg.user_id], 'organizer_summary', 'No meet planned yet',
        'Pick a day from the availability summary and create this week''s meet.',
        '/events/new', 'organizer_event_nudge:' || v_ws);
      v_done := array_append(v_done, 'organizer_event_nudge');
    end if;
  end if;

  return to_jsonb(v_done);
end;
$$;

-- One day of my availability (the calendar). Null clears it. The week is created if needed;
-- weeks that are over are locked. Moods aren't touched.
create function public.set_my_day(p_club_id uuid, p_date date, p_state public.availability_state)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_ws   date;
  v_week public.weeks;
begin
  if v_uid is null or not coalesce(public.is_club_member(p_club_id), false) then
    raise exception 'Not a member of this club' using errcode = '42501';
  end if;
  if p_date is null then
    raise exception 'Pick a day' using errcode = '22023';
  end if;
  v_ws := p_date - (extract(isodow from p_date)::int - 1);
  if v_ws < public.club_week_start(p_club_id, now()) then
    raise exception 'This week is over' using errcode = 'P0001';
  end if;
  v_week := public.ensure_week(p_club_id, v_ws);
  if now() >= v_week.closes_at then
    raise exception 'This week is over' using errcode = 'P0001';
  end if;

  if p_state is null then
    delete from public.weekly_availability
     where week_id = v_week.id and user_id = v_uid and day = extract(isodow from p_date)::smallint;
  else
    insert into public.weekly_availability (week_id, user_id, day, state)
    values (v_week.id, v_uid, extract(isodow from p_date)::smallint, p_state)
    on conflict (week_id, user_id, day) do update
      set state = excluded.state
      where public.weekly_availability.state is distinct from excluded.state;
  end if;
end;
$$;

revoke all on function public.run_event_jobs(uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.set_my_day(uuid, date, public.availability_state) from public, anon;
grant execute on function public.set_my_day(uuid, date, public.availability_state) to authenticated;
