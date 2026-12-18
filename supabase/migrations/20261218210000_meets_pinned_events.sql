-- Product changes (2026-12-18):
--  * "Gathering" is now called a "meet" (texts, channel name).
--  * Monthly Table is removed: no Monthly Table category, hosts, discussion topics,
--    topic reminders or Monthly Table chat channel.
--  * Pinned events: admins pin events to the top of the Home screen.
--  * Roles are fixed: nobody can change a member's role through the API.
-- Existing Monthly Table events become ordinary "other" events (RSVPs and history kept).
-- Replaced functions keep their signatures, so their grants carry over.

-- -----------------------------------------------------------------------------
-- 1. Events: no more Monthly Table category or hosts
-- -----------------------------------------------------------------------------
update public.events set category = 'other', host_id = null where category = 'monthly_table';
update public.events set host_id = null where host_id is not null;

-- The enum value stays (Postgres can't drop enum values without rebuilding every
-- dependent function); this constraint keeps it unused.
alter table public.events add constraint events_no_monthly_table check (category <> 'monthly_table');
alter table public.events add constraint events_no_host check (host_id is null);

create or replace function public.can_create_event(p_club_id uuid, p_category public.event_category, p_starts_at timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  -- Admins create anything; the week's organizer creates events starting in their week.
  select public.is_club_admin(p_club_id)
      or (exists (
            select 1 from public.club_members m
            where m.club_id = p_club_id and m.user_id = (select auth.uid()) and m.status = 'active')
          and exists (
            select 1
            from public.organizer_assignments a
            join public.weeks w on w.id = a.week_id
            where w.club_id = p_club_id
              and w.week_start = public.club_week_start(p_club_id, p_starts_at)
              and a.user_id = (select auth.uid())));
$$;

-- p_host_id is kept for signature compatibility and ignored.
create or replace function public.create_event(
  p_club_id      uuid,
  p_request_id   uuid,
  p_category     public.event_category,
  p_title        text,
  p_description  text,
  p_starts_at    timestamptz,
  p_ends_at      timestamptz,
  p_location     text,
  p_external_url text,
  p_host_id      uuid
)
returns public.events
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_event public.events;
begin
  -- Idempotent retry: same request id → same event.
  select * into v_event from public.events where request_id = p_request_id;
  if v_event.id is not null then
    if v_event.created_by is distinct from v_uid then
      raise exception 'Duplicate request' using errcode = '42501';
    end if;
    return v_event;
  end if;

  if p_category = 'monthly_table' then
    raise exception 'Monthly Table events are no longer available' using errcode = 'P0001';
  end if;
  if not public.can_create_event(p_club_id, p_category, p_starts_at) then
    raise exception 'Only admins, or this week''s organizer, can create this event' using errcode = '42501';
  end if;
  if p_starts_at < now() - interval '1 hour' then
    raise exception 'The event can''t start in the past' using errcode = 'P0001';
  end if;

  insert into public.events (club_id, request_id, week_start, category, title, description,
                             starts_at, ends_at, location, external_url, organizer_id, created_by)
  values (p_club_id, p_request_id, public.club_week_start(p_club_id, p_starts_at), p_category,
          btrim(p_title), coalesce(btrim(p_description), ''), p_starts_at, p_ends_at,
          coalesce(btrim(p_location), ''), nullif(btrim(p_external_url), ''), v_uid, v_uid)
  returning * into v_event;

  -- The organizer is attending by default.
  insert into public.event_attendance (event_id, user_id, rsvp) values (v_event.id, v_uid, 'attending');

  perform public.enqueue_notifications(
    p_club_id, public.event_audience(v_event), 'event_created',
    'New event: ' || v_event.title,
    public.format_event_when(v_event) || '. Let everyone know if you''re coming.',
    '/events/' || v_event.id, 'event_created:' || v_event.id);
  return v_event;
end;
$$;

create or replace function public.update_event(
  p_event_id     uuid,
  p_category     public.event_category,
  p_title        text,
  p_description  text,
  p_starts_at    timestamptz,
  p_ends_at      timestamptz,
  p_location     text,
  p_external_url text,
  p_host_id      uuid
)
returns public.events
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old public.events;
  v_new public.events;
begin
  select * into v_old from public.events where id = p_event_id for update;
  if v_old.id is null or not public.can_manage_event(v_old) then
    raise exception 'You can''t edit this event' using errcode = '42501';
  end if;
  if v_old.status = 'cancelled' then
    raise exception 'This event was cancelled' using errcode = 'P0001';
  end if;
  if p_category = 'monthly_table' then
    raise exception 'Monthly Table events are no longer available' using errcode = 'P0001';
  end if;
  if not public.is_club_admin(v_old.club_id)
     and public.club_week_start(v_old.club_id, p_starts_at) <> v_old.week_start
     and not public.can_create_event(v_old.club_id, p_category, p_starts_at) then
    raise exception 'You can only move the event within your organizing week' using errcode = '42501';
  end if;

  update public.events set
    category     = p_category,
    week_start   = public.club_week_start(club_id, p_starts_at),
    title        = btrim(p_title),
    description  = coalesce(btrim(p_description), ''),
    starts_at    = p_starts_at,
    ends_at      = p_ends_at,
    location     = coalesce(btrim(p_location), ''),
    external_url = nullif(btrim(p_external_url), '')
  where id = p_event_id
  returning * into v_new;

  -- Only changes that affect plans are worth a notification.
  if v_new.starts_at is distinct from v_old.starts_at
     or v_new.ends_at is distinct from v_old.ends_at
     or v_new.location is distinct from v_old.location then
    perform public.enqueue_notifications(
      v_new.club_id, public.event_audience(v_new), 'event_updated',
      'Event changed: ' || v_new.title,
      'Now: ' || public.format_event_when(v_new) || '.',
      '/events/' || v_new.id, 'event_updated:' || v_new.id || ':' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISSUS'));
  end if;
  return v_new;
end;
$$;

-- -----------------------------------------------------------------------------
-- 2. Discussion topics: removed
-- -----------------------------------------------------------------------------
drop function public.open_topic_event(uuid);
drop function public.propose_topic(uuid, text, text);
drop function public.delete_topic(uuid);
drop function public.set_topic_vote(uuid, boolean);
drop function public.select_topic(uuid, boolean);
drop table public.discussion_topic_votes;
drop table public.discussion_topics;

-- -----------------------------------------------------------------------------
-- 3. Scheduled event jobs: no topic call, one reminder category
-- -----------------------------------------------------------------------------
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
  v_done   text[] := '{}';
begin
  select c.timezone, s.schedule into v_tz, v_sched
  from public.clubs c join public.club_settings s on s.club_id = c.id where c.id = p_club_id;

  -- 1. Reminder ~24 h before, to people attending or maybe. Skipped for events created
  --    within the last day (their "new event" notification is recent enough).
  for v_event in
    select * from public.events e
    where e.club_id = p_club_id and e.status = 'scheduled'
      and e.starts_at > p_now + interval '1 hour' and e.starts_at <= p_now + interval '24 hours'
      and e.created_at <= e.starts_at - interval '24 hours'
  loop
    if public.claim_job(p_club_id, 'event_reminder', v_event.id::text) then
      select coalesce(array_agg(a.user_id), '{}') into v_users
      from public.event_attendance a
      join public.club_members m on m.club_id = p_club_id and m.user_id = a.user_id and m.status = 'active'
      where a.event_id = v_event.id and a.rsvp in ('attending', 'maybe');
      perform public.enqueue_notifications(
        p_club_id, v_users, 'event_reminder',
        'Coming up: ' || v_event.title, public.format_event_when(v_event) || '.',
        '/events/' || v_event.id, 'event_reminder:' || v_event.id);
      v_done := array_append(v_done, 'event_reminder:' || v_event.id);
    end if;
  end loop;

  -- 2. Organizer nudge at summary time when the week has no event yet.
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

-- -----------------------------------------------------------------------------
-- 4. Weekly texts: "gathering" → "meet"
-- -----------------------------------------------------------------------------
create or replace function public.run_club_jobs(p_club_id uuid, p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tz      text;
  v_sched   jsonb;
  v_ws      date;
  v_week    public.weeks;
  v_asg     public.organizer_assignments;
  v_slot    jsonb;
  v_idx     int := 0;
  v_at      timestamptz;
  v_missing uuid[];
  v_summary jsonb;
  v_top     text;
  v_done    text[] := '{}';
begin
  select c.timezone, s.schedule into v_tz, v_sched
  from public.clubs c join public.club_settings s on s.club_id = c.id where c.id = p_club_id;

  v_ws := public.club_week_start(p_club_id, p_now);
  v_week := public.ensure_week(p_club_id, v_ws);
  perform public.ensure_week(p_club_id, v_ws + 7);

  -- 1. Week opens: assign organizer, invite everyone to submit.
  if p_now >= v_week.opens_at and p_now < v_week.closes_at
     and public.claim_job(p_club_id, 'week_open', v_ws::text) then
    v_asg := public.assign_organizer(v_week.id);
    perform public.enqueue_notifications(
      p_club_id, public.active_member_ids(p_club_id), 'availability_open',
      'When are you free this week?',
      'Weekly availability is open. Deadline: ' || to_char(v_week.deadline_at at time zone v_tz, 'Dy HH24:MI') || '.',
      '/availability', 'availability_open:' || v_ws);
    if v_asg.id is not null then
      perform public.enqueue_notifications(
        p_club_id, array[v_asg.user_id], 'organizer_assigned', 'You''re organizing this week',
        'You''re this week''s organizer. Check availability on Wednesday and plan the meet.',
        '/rotation', 'organizer_assigned:' || v_ws || ':' || v_asg.user_id);
    end if;
    v_done := array_append(v_done, 'week_open');
  end if;

  -- 2. Reminders before the deadline, only to active members who haven't submitted.
  for v_slot in select * from jsonb_array_elements(coalesce(v_sched -> 'availability_reminders', '[]')) loop
    v_idx := v_idx + 1;
    v_at := public.schedule_ts(v_tz, v_ws, v_slot);
    if p_now >= v_at and p_now < v_week.deadline_at and p_now >= v_week.opens_at
       and public.claim_job(p_club_id, 'availability_reminder:' || v_idx, v_ws::text) then
      select coalesce(array_agg(m.user_id), '{}') into v_missing
      from public.club_members m
      where m.club_id = p_club_id and m.status = 'active'
        and not exists (select 1 from public.weekly_availability a
                        where a.week_id = v_week.id and a.user_id = m.user_id);
      perform public.enqueue_notifications(
        p_club_id, v_missing, 'availability_reminder', 'Reminder: availability',
        'You haven''t shared your availability yet. Deadline: '
          || to_char(v_week.deadline_at at time zone v_tz, 'Dy HH24:MI') || '.',
        '/availability', 'availability_reminder:' || v_ws || ':' || v_idx);
      v_done := array_append(v_done, 'availability_reminder:' || v_idx);
    end if;
  end loop;

  -- 3. Organizer summary.
  v_at := public.schedule_ts(v_tz, v_ws, v_sched -> 'organizer_summary');
  if p_now >= v_at and p_now < v_week.closes_at
     and public.claim_job(p_club_id, 'organizer_summary', v_ws::text) then
    select * into v_asg from public.organizer_assignments where week_id = v_week.id;
    if v_asg.id is not null then
      v_summary := public.compute_week_summary(v_week.id);
      select string_agg(public.day_name(d::int) || ' (' || (v_summary -> 'days' -> (d::int - 1) ->> 'available') || ')', ', ')
        into v_top from jsonb_array_elements_text(v_summary -> 'top_days') d;
      perform public.enqueue_notifications(
        p_club_id, array[v_asg.user_id], 'organizer_summary', 'Availability summary',
        coalesce('Best days: ' || v_top || '. ', 'No one is available yet. ')
          || (v_summary ->> 'submitted_count') || ' of ' || (v_summary ->> 'member_count')
          || ' members responded. Time to plan the meet!',
        '/availability', 'organizer_summary:' || v_ws);
    end if;
    v_done := array_append(v_done, 'organizer_summary');
  end if;

  return jsonb_build_object('club_id', p_club_id, 'week_start', v_ws, 'ran', to_jsonb(v_done));
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. Chat: "Meet" channel, no Monthly Table channel
-- -----------------------------------------------------------------------------
create or replace function public.ensure_default_channels(p_club_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.chat_channels (club_id, slug, name, description, kind, position) values
    (p_club_id, 'general', 'General', 'Anything and everything', 'public', 10),
    (p_club_id, 'weekly', 'Meet', 'Planning this week''s meet', 'public', 20),
    (p_club_id, 'trips', 'Trips and activities', 'Trips, hikes and other plans', 'public', 40),
    (p_club_id, 'announcements', 'Announcements', 'Club news from the admins', 'announcements', 50)
  on conflict (club_id, slug) do nothing;
$$;

create or replace function public.event_channel_slug(p_category public.event_category)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_category
    when 'weekly' then 'weekly'
    when 'trip' then 'trips'
    else 'general' end;
$$;

create or replace function public.events_chat_posts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payload jsonb := jsonb_build_object('url', '/events/' || new.id, 'event_id', new.id);
begin
  if tg_op = 'INSERT' then
    perform public.post_system_message(new.club_id, public.event_channel_slug(new.category),
      'New event: ' || new.title || ' · ' || public.format_event_when(new), v_payload);
  elsif new.status = 'cancelled' and old.status <> 'cancelled' then
    perform public.post_system_message(new.club_id, public.event_channel_slug(new.category),
      'Cancelled: ' || new.title || coalesce(' (' || new.cancel_reason || ')', ''), v_payload);
  elsif new.status = 'scheduled'
        and (new.starts_at is distinct from old.starts_at or new.location is distinct from old.location) then
    perform public.post_system_message(new.club_id, public.event_channel_slug(new.category),
      'Changed: ' || new.title || ' is now ' || public.format_event_when(new), v_payload);
  end if;
  return new;
end;
$$;

-- Rename the weekly channel where an admin hasn't renamed it already.
update public.chat_channels
   set name = 'Meet', description = 'Planning this week''s meet'
 where slug = 'weekly' and name = 'Weekly gatherings';

-- Monthly Table channel: delete it if nobody wrote in it (only automatic posts),
-- otherwise archive it so members' messages are kept.
delete from public.chat_channels c
 where c.slug = 'monthly-table'
   and not exists (select 1 from public.chat_messages m where m.channel_id = c.id and m.kind = 'user');
update public.chat_channels set is_archived = true where slug = 'monthly-table';

-- -----------------------------------------------------------------------------
-- 6. Notification settings: the Monthly Table category is gone
-- -----------------------------------------------------------------------------
delete from public.notification_preferences where category = 'monthly_table_reminder';

-- -----------------------------------------------------------------------------
-- 7. Pinned events (admin only): shown at the top of the Home screen
-- -----------------------------------------------------------------------------
alter table public.events add column pinned boolean not null default false;
create index events_club_pinned_idx on public.events (club_id, starts_at) where pinned;

create function public.set_event_pinned(p_event_id uuid, p_pinned boolean)
returns public.events
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event public.events;
begin
  select * into v_event from public.events where id = p_event_id for update;
  if v_event.id is null or not coalesce(public.is_club_admin(v_event.club_id), false) then
    raise exception 'Only admins can pin events' using errcode = '42501';
  end if;
  update public.events set pinned = coalesce(p_pinned, false) where id = p_event_id returning * into v_event;
  return v_event;
end;
$$;

-- Function privileges (PUBLIC gets EXECUTE by default; see core migration).
revoke execute on function public.set_event_pinned(uuid, boolean) from public, anon;
grant execute on function public.set_event_pinned(uuid, boolean) to authenticated;

-- -----------------------------------------------------------------------------
-- 8. Roles are fixed (decision: one admin, set by bootstrap_club). Admins still
--    manage status (pause / re-activate / remove) and member_since. Changing a
--    role is a deliberate SQL Editor task, not an app feature.
-- -----------------------------------------------------------------------------
revoke update (role) on public.club_members from authenticated;
