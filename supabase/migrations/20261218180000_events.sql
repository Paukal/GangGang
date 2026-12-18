-- =============================================================================
-- GangGang — Phase 3: events, RSVPs, Monthly Table discussion topics.
--
-- All writes go through SECURITY DEFINER RPCs (authorization + notifications in
-- one transaction); clients get SELECT only. Monthly Table is an event category.
-- =============================================================================

create type public.event_category as enum ('weekly', 'monthly_table', 'trip', 'other');
create type public.event_status as enum ('scheduled', 'cancelled');
create type public.rsvp_state as enum ('attending', 'maybe', 'not_attending');

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table public.events (
  id            uuid primary key default gen_random_uuid(),
  club_id       uuid not null references public.clubs (id) on delete cascade,
  -- Client-generated idempotency key: a double-submitted form creates one event.
  request_id    uuid not null unique,
  -- Club-local Monday of starts_at (weeks are keyed by Monday).
  week_start    date not null check (extract(isodow from week_start) = 1),
  category      public.event_category not null default 'weekly',
  title         text not null check (char_length(btrim(title)) between 1 and 120),
  description   text not null default '' check (char_length(description) <= 4000),
  starts_at     timestamptz not null,
  ends_at       timestamptz check (ends_at is null or ends_at > starts_at),
  location      text not null default '' check (char_length(location) <= 200),
  external_url  text check (external_url is null or (external_url ~ '^https?://' and char_length(external_url) <= 500)),
  organizer_id  uuid references public.profiles (id) on delete set null,
  -- Monthly Table host / discussion moderator.
  host_id       uuid references public.profiles (id) on delete set null,
  status        public.event_status not null default 'scheduled',
  cancelled_at  timestamptz,
  cancel_reason text check (cancel_reason is null or char_length(cancel_reason) <= 300),
  created_by    uuid references public.profiles (id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index events_club_starts_idx on public.events (club_id, starts_at);
create index events_club_week_idx on public.events (club_id, week_start);
create trigger events_updated_at before update on public.events
  for each row execute function public.set_updated_at();

create table public.event_attendance (
  event_id    uuid not null references public.events (id) on delete cascade,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  rsvp        public.rsvp_state not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (event_id, user_id)
);
create index event_attendance_user_idx on public.event_attendance (user_id);
create trigger event_attendance_updated_at before update on public.event_attendance
  for each row execute function public.set_updated_at();

create table public.discussion_topics (
  id           uuid primary key default gen_random_uuid(),
  event_id     uuid not null references public.events (id) on delete cascade,
  club_id      uuid not null references public.clubs (id) on delete cascade,
  proposed_by  uuid references public.profiles (id) on delete set null,
  title        text not null check (char_length(btrim(title)) between 1 and 120),
  details      text not null default '' check (char_length(details) <= 1000),
  selected     boolean not null default false,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index discussion_topics_event_idx on public.discussion_topics (event_id);
create trigger discussion_topics_updated_at before update on public.discussion_topics
  for each row execute function public.set_updated_at();

create table public.discussion_topic_votes (
  topic_id    uuid not null references public.discussion_topics (id) on delete cascade,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (topic_id, user_id)
);
create index discussion_topic_votes_user_idx on public.discussion_topic_votes (user_id);
create trigger discussion_topic_votes_updated_at before update on public.discussion_topic_votes
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
-- When an event is over (open-ended events count as 4 hours).
create function public.event_end(p_event public.events)
returns timestamptz
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_event.ends_at, p_event.starts_at + interval '4 hours');
$$;

-- Admin, the event's organizer, or (Monthly Table) its host.
create function public.can_manage_event(p_event public.events)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  -- coalesce: with a NULL host, `uid in (organizer, NULL)` is NULL, not false, and
  -- `not NULL` would let callers through.
  select coalesce(public.is_club_admin(p_event.club_id)
                  or (select auth.uid()) = p_event.organizer_id
                  or (select auth.uid()) = p_event.host_id, false);
$$;

-- Admins create anything. The organizer assigned to a week creates non-Monthly-Table
-- events that start in that week.
create function public.can_create_event(p_club_id uuid, p_category public.event_category, p_starts_at timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_club_admin(p_club_id)
      or (p_category <> 'monthly_table'
          and exists (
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

create function public.format_event_when(p_event public.events)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select to_char(p_event.starts_at at time zone c.timezone, 'Dy DD Mon, HH24:MI')
         || case when p_event.location <> '' then ' · ' || p_event.location else '' end
  from public.clubs c where c.id = p_event.club_id;
$$;

-- Active members except the actor and anyone who said they're not coming.
create function public.event_audience(p_event public.events)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(m.user_id), '{}')
  from public.club_members m
  where m.club_id = p_event.club_id and m.status = 'active'
    and m.user_id is distinct from (select auth.uid())
    and not exists (select 1 from public.event_attendance a
                    where a.event_id = p_event.id and a.user_id = m.user_id and a.rsvp = 'not_attending');
$$;

create function public.validate_event_host(p_club_id uuid, p_host_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_host_id is not null and not exists (
    select 1 from public.club_members
    where club_id = p_club_id and user_id = p_host_id and status in ('active', 'paused')) then
    raise exception 'The host must be a club member' using errcode = 'P0001';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Event RPCs
-- ---------------------------------------------------------------------------
create function public.create_event(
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

  if not public.can_create_event(p_club_id, p_category, p_starts_at) then
    raise exception 'Only admins, or this week''s organizer, can create this event' using errcode = '42501';
  end if;
  if p_starts_at < now() - interval '1 hour' then
    raise exception 'The event can''t start in the past' using errcode = 'P0001';
  end if;
  perform public.validate_event_host(p_club_id, p_host_id);

  insert into public.events (club_id, request_id, week_start, category, title, description,
                             starts_at, ends_at, location, external_url, organizer_id, host_id, created_by)
  values (p_club_id, p_request_id, public.club_week_start(p_club_id, p_starts_at), p_category,
          btrim(p_title), coalesce(btrim(p_description), ''), p_starts_at, p_ends_at,
          coalesce(btrim(p_location), ''), nullif(btrim(p_external_url), ''), v_uid,
          case when p_category = 'monthly_table' then p_host_id end, v_uid)
  returning * into v_event;

  -- The organizer is attending by default.
  insert into public.event_attendance (event_id, user_id, rsvp) values (v_event.id, v_uid, 'attending');

  perform public.enqueue_notifications(
    p_club_id, public.event_audience(v_event), 'event_created',
    case when p_category = 'monthly_table' then 'Monthly Table: ' else 'New event: ' end || v_event.title,
    public.format_event_when(v_event) || '. Let everyone know if you''re coming.',
    '/events/' || v_event.id, 'event_created:' || v_event.id);
  return v_event;
end;
$$;

create function public.update_event(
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
  v_is_admin boolean;
begin
  select * into v_old from public.events where id = p_event_id for update;
  if v_old.id is null or not public.can_manage_event(v_old) then
    raise exception 'You can''t edit this event' using errcode = '42501';
  end if;
  if v_old.status = 'cancelled' then
    raise exception 'This event was cancelled' using errcode = 'P0001';
  end if;

  v_is_admin := public.is_club_admin(v_old.club_id);
  if not v_is_admin then
    if p_category <> v_old.category and 'monthly_table' in (p_category, v_old.category) then
      raise exception 'Only admins can change Monthly Table events' using errcode = '42501';
    end if;
    if public.club_week_start(v_old.club_id, p_starts_at) <> v_old.week_start
       and (select auth.uid()) is distinct from v_old.host_id
       and not public.can_create_event(v_old.club_id, p_category, p_starts_at) then
      raise exception 'You can only move the event within your organizing week' using errcode = '42501';
    end if;
  end if;
  perform public.validate_event_host(v_old.club_id, p_host_id);

  update public.events set
    category     = p_category,
    week_start   = public.club_week_start(club_id, p_starts_at),
    title        = btrim(p_title),
    description  = coalesce(btrim(p_description), ''),
    starts_at    = p_starts_at,
    ends_at      = p_ends_at,
    location     = coalesce(btrim(p_location), ''),
    external_url = nullif(btrim(p_external_url), ''),
    host_id      = case when p_category = 'monthly_table' then p_host_id end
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

create function public.cancel_event(p_event_id uuid, p_reason text default null)
returns public.events
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event public.events;
begin
  select * into v_event from public.events where id = p_event_id for update;
  if v_event.id is null or not public.can_manage_event(v_event) then
    raise exception 'You can''t cancel this event' using errcode = '42501';
  end if;
  if v_event.status = 'cancelled' then
    return v_event;
  end if;

  update public.events
     set status = 'cancelled', cancelled_at = now(), cancel_reason = nullif(btrim(p_reason), '')
   where id = p_event_id
  returning * into v_event;

  perform public.enqueue_notifications(
    v_event.club_id, public.event_audience(v_event), 'event_cancelled',
    'Cancelled: ' || v_event.title,
    public.format_event_when(v_event) || coalesce('. ' || v_event.cancel_reason, '') || '.',
    '/events/' || v_event.id, 'event_cancelled:' || v_event.id);
  return v_event;
end;
$$;

create function public.set_rsvp(p_event_id uuid, p_rsvp public.rsvp_state)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event public.events;
begin
  select * into v_event from public.events where id = p_event_id;
  if v_event.id is null or not public.is_club_member(v_event.club_id) then
    raise exception 'Event not found' using errcode = '42501';
  end if;
  if v_event.status = 'cancelled' then
    raise exception 'This event was cancelled' using errcode = 'P0001';
  end if;
  if now() >= public.event_end(v_event) then
    raise exception 'This event is over' using errcode = 'P0001';
  end if;

  insert into public.event_attendance (event_id, user_id, rsvp)
  values (p_event_id, (select auth.uid()), p_rsvp)
  on conflict (event_id, user_id) do update set rsvp = excluded.rsvp;
end;
$$;

-- ---------------------------------------------------------------------------
-- Monthly Table topics
-- ---------------------------------------------------------------------------
create function public.open_topic_event(p_event_id uuid)
returns public.events
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_event public.events;
begin
  select * into v_event from public.events where id = p_event_id;
  if v_event.id is null or not public.is_club_member(v_event.club_id) then
    raise exception 'Event not found' using errcode = '42501';
  end if;
  if v_event.category <> 'monthly_table' then
    raise exception 'Topics are only for Monthly Table events' using errcode = 'P0001';
  end if;
  if v_event.status = 'cancelled' or now() >= v_event.starts_at then
    raise exception 'Topic suggestions and voting are closed' using errcode = 'P0001';
  end if;
  return v_event;
end;
$$;

create function public.propose_topic(p_event_id uuid, p_title text, p_details text default '')
returns public.discussion_topics
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event public.events := public.open_topic_event(p_event_id);
  v_topic public.discussion_topics;
begin
  if (select count(*) from public.discussion_topics
      where event_id = p_event_id and proposed_by = (select auth.uid())) >= 5 then
    raise exception 'You can suggest up to 5 topics per Monthly Table' using errcode = 'P0001';
  end if;
  insert into public.discussion_topics (event_id, club_id, proposed_by, title, details)
  values (p_event_id, v_event.club_id, (select auth.uid()), btrim(p_title), coalesce(btrim(p_details), ''))
  returning * into v_topic;
  -- Proposing counts as a vote.
  insert into public.discussion_topic_votes (topic_id, user_id) values (v_topic.id, (select auth.uid()));
  return v_topic;
end;
$$;

create function public.delete_topic(p_topic_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_topic public.discussion_topics;
  v_event public.events;
begin
  select * into v_topic from public.discussion_topics where id = p_topic_id;
  select * into v_event from public.events where id = v_topic.event_id;
  if v_topic.id is null
     or not coalesce(public.can_manage_event(v_event)
             or (v_topic.proposed_by = (select auth.uid()) and not v_topic.selected and now() < v_event.starts_at), false) then
    raise exception 'You can''t delete this topic' using errcode = '42501';
  end if;
  delete from public.discussion_topics where id = p_topic_id;
end;
$$;

create function public.set_topic_vote(p_topic_id uuid, p_vote boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_topic public.discussion_topics;
begin
  select * into v_topic from public.discussion_topics where id = p_topic_id;
  if v_topic.id is null then
    raise exception 'Topic not found' using errcode = '42501';
  end if;
  perform public.open_topic_event(v_topic.event_id);
  if p_vote then
    insert into public.discussion_topic_votes (topic_id, user_id)
    values (p_topic_id, (select auth.uid())) on conflict do nothing;
  else
    delete from public.discussion_topic_votes where topic_id = p_topic_id and user_id = (select auth.uid());
  end if;
end;
$$;

create function public.select_topic(p_topic_id uuid, p_selected boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_topic public.discussion_topics;
  v_event public.events;
begin
  select * into v_topic from public.discussion_topics where id = p_topic_id;
  select * into v_event from public.events where id = v_topic.event_id;
  if v_topic.id is null or not public.can_manage_event(v_event) then
    raise exception 'Only the host or an admin can select topics' using errcode = '42501';
  end if;
  update public.discussion_topics set selected = p_selected where id = p_topic_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Scheduler: event reminders, Monthly Table topic call, organizer nudge.
-- ---------------------------------------------------------------------------
create function public.run_event_jobs(p_club_id uuid, p_now timestamptz)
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
        p_club_id, v_users,
        case when v_event.category = 'monthly_table' then 'monthly_table_reminder' else 'event_reminder' end,
        'Coming up: ' || v_event.title, public.format_event_when(v_event) || '.',
        '/events/' || v_event.id, 'event_reminder:' || v_event.id);
      v_done := array_append(v_done, 'event_reminder:' || v_event.id);
    end if;
  end loop;

  -- 2. Monthly Table: call for topics ~3 days before, to everyone not declined.
  for v_event in
    select * from public.events e
    where e.club_id = p_club_id and e.status = 'scheduled' and e.category = 'monthly_table'
      and e.starts_at > p_now + interval '24 hours' and e.starts_at <= p_now + interval '3 days'
      and e.created_at <= e.starts_at - interval '3 days'
  loop
    if public.claim_job(p_club_id, 'monthly_table_topics', v_event.id::text) then
      select coalesce(array_agg(m.user_id), '{}') into v_users
      from public.club_members m
      where m.club_id = p_club_id and m.status = 'active'
        and not exists (select 1 from public.event_attendance a
                        where a.event_id = v_event.id and a.user_id = m.user_id and a.rsvp = 'not_attending');
      perform public.enqueue_notifications(
        p_club_id, v_users, 'monthly_table_reminder', 'Monthly Table: suggest topics',
        public.format_event_when(v_event) || '. Suggest and vote on discussion topics.',
        '/events/' || v_event.id, 'monthly_table_topics:' || v_event.id);
      v_done := array_append(v_done, 'monthly_table_topics:' || v_event.id);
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
                       where e.club_id = p_club_id and e.week_start = v_ws
                         and e.status = 'scheduled' and e.category <> 'monthly_table')
       and public.claim_job(p_club_id, 'organizer_event_nudge', v_ws::text) then
      perform public.enqueue_notifications(
        p_club_id, array[v_asg.user_id], 'organizer_summary', 'No event planned yet',
        'Pick a day from the availability summary and create this week''s event.',
        '/events/new', 'organizer_event_nudge:' || v_ws);
      v_done := array_append(v_done, 'organizer_event_nudge');
    end if;
  end if;

  return to_jsonb(v_done);
end;
$$;

create or replace function public.run_scheduled_jobs(p_now timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_club    uuid;
  v_results jsonb := '[]';
begin
  for v_club in select c.id from public.clubs c join public.club_settings s on s.club_id = c.id loop
    begin
      v_results := v_results || (public.run_club_jobs(v_club, p_now)
                                 || jsonb_build_object('events', public.run_event_jobs(v_club, p_now)));
    exception when others then
      -- One club's failure must not block the others; its claims roll back and retry next tick.
      v_results := v_results || jsonb_build_object('club_id', v_club, 'error', sqlerrm);
      raise warning 'run_scheduled_jobs(%) failed: %', v_club, sqlerrm;
    end;
  end loop;
  return v_results;
end;
$$;

-- ---------------------------------------------------------------------------
-- Realtime (RLS applies to subscribers)
-- ---------------------------------------------------------------------------
alter publication supabase_realtime add table
  public.events, public.event_attendance, public.discussion_topics, public.discussion_topic_votes;

-- ---------------------------------------------------------------------------
-- Grants & RLS: read-only for members; writes via the RPCs above.
-- ---------------------------------------------------------------------------
revoke all on public.events, public.event_attendance, public.discussion_topics,
  public.discussion_topic_votes from anon, authenticated;
grant select on public.events, public.event_attendance, public.discussion_topics,
  public.discussion_topic_votes to authenticated;

alter table public.events                 enable row level security;
alter table public.event_attendance       enable row level security;
alter table public.discussion_topics      enable row level security;
alter table public.discussion_topic_votes enable row level security;

create policy "members read events" on public.events
  for select to authenticated using (public.is_club_member(club_id));
create policy "members read attendance" on public.event_attendance
  for select to authenticated
  using (exists (select 1 from public.events e where e.id = event_id and public.is_club_member(e.club_id)));
create policy "members read topics" on public.discussion_topics
  for select to authenticated using (public.is_club_member(club_id));
create policy "members read topic votes" on public.discussion_topic_votes
  for select to authenticated
  using (exists (select 1 from public.discussion_topics t where t.id = topic_id and public.is_club_member(t.club_id)));

revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function public.get_invitation(text) to anon, authenticated;
grant execute on function
  public.is_club_member(uuid),
  public.is_club_admin(uuid),
  public.shares_club_with(uuid),
  public.can_read_avatar_folder(text),
  public.can_access_week(uuid),
  public.club_week_start(uuid, timestamptz),
  public.ensure_current_week(uuid),
  public.submit_week(uuid, jsonb, smallint, text, boolean),
  public.week_summary(uuid),
  public.preview_rotation(uuid, int),
  public.override_organizer(uuid, uuid),
  public.request_organizer_replacement(uuid, text),
  public.take_over_organizer(uuid),
  public.set_rotation_order(uuid, uuid[]),
  public.create_invitation(uuid, text, text),
  public.revoke_invitation(uuid),
  public.accept_invitation_token(text),
  public.create_event(uuid, uuid, public.event_category, text, text, timestamptz, timestamptz, text, text, uuid),
  public.update_event(uuid, public.event_category, text, text, timestamptz, timestamptz, text, text, uuid),
  public.cancel_event(uuid, text),
  public.set_rsvp(uuid, public.rsvp_state),
  public.propose_topic(uuid, text, text),
  public.delete_topic(uuid),
  public.set_topic_vote(uuid, boolean),
  public.select_topic(uuid, boolean)
to authenticated;
