-- =============================================================================
-- GangGang — Phase 2: weeks, availability, mood, organizer rotation,
-- notification queue (delivery comes in Phase 4) and the scheduler.
-- =============================================================================

create type public.availability_state as enum ('available', 'maybe', 'unavailable');
create type public.assignment_source  as enum ('rotation', 'override', 'swap');
create type public.assignment_status  as enum ('assigned', 'replacement_requested');

-- ---------------------------------------------------------------------------
-- Time helpers. Schedule slots are {"dow": 1-7, "time": "HH:MM"} in club-local time.
-- ---------------------------------------------------------------------------
create function public.schedule_ts(p_tz text, p_week_start date, p_slot jsonb)
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select ((p_week_start + ((p_slot ->> 'dow')::int - 1)) + (p_slot ->> 'time')::time) at time zone p_tz;
$$;

-- Monday (club-local) of the week containing p_at.
create function public.club_week_start(p_club_id uuid, p_at timestamptz default now())
returns date
language sql
stable
security definer
set search_path = ''
as $$
  select l - (extract(isodow from l)::int - 1)
  from (select (p_at at time zone c.timezone)::date as l from public.clubs c where c.id = p_club_id) x;
$$;

-- ---------------------------------------------------------------------------
-- weeks
-- ---------------------------------------------------------------------------
create table public.weeks (
  id           uuid primary key default gen_random_uuid(),
  club_id      uuid not null references public.clubs (id) on delete cascade,
  week_start   date not null check (extract(isodow from week_start) = 1),
  opens_at     timestamptz not null,
  deadline_at  timestamptz not null,
  closes_at    timestamptz not null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (club_id, week_start)
);
create trigger weeks_updated_at before update on public.weeks
  for each row execute function public.set_updated_at();

create function public.ensure_week(p_club_id uuid, p_week_start date)
returns public.weeks
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tz    text;
  v_sched jsonb;
  v_week  public.weeks;
begin
  if extract(isodow from p_week_start) <> 1 then
    raise exception 'week_start % is not a Monday', p_week_start;
  end if;

  select c.timezone, s.schedule into v_tz, v_sched
  from public.clubs c join public.club_settings s on s.club_id = c.id
  where c.id = p_club_id;
  if v_tz is null then
    raise exception 'Unknown club %', p_club_id;
  end if;

  insert into public.weeks (club_id, week_start, opens_at, deadline_at, closes_at)
  values (
    p_club_id,
    p_week_start,
    public.schedule_ts(v_tz, p_week_start, v_sched -> 'availability_open'),
    public.schedule_ts(v_tz, p_week_start, v_sched -> 'availability_deadline'),
    public.schedule_ts(v_tz, p_week_start + 7, '{"dow": 1, "time": "00:00"}')
  )
  on conflict (club_id, week_start) do nothing;

  select * into v_week from public.weeks where club_id = p_club_id and week_start = p_week_start;
  return v_week;
end;
$$;

create function public.can_access_week(p_week_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.weeks w where w.id = p_week_id and public.is_club_member(w.club_id)
  );
$$;

-- ---------------------------------------------------------------------------
-- weekly_availability / weekly_moods (written only through submit_week)
-- ---------------------------------------------------------------------------
create table public.weekly_availability (
  week_id     uuid not null references public.weeks (id) on delete cascade,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  day         smallint not null check (day between 1 and 7),
  state       public.availability_state not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (week_id, user_id, day)
);
create trigger weekly_availability_updated_at before update on public.weekly_availability
  for each row execute function public.set_updated_at();

create table public.weekly_moods (
  week_id     uuid not null references public.weeks (id) on delete cascade,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  score       smallint not null check (score between 1 and 5),
  comment     text check (comment is null or char_length(comment) <= 280),
  is_visible  boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (week_id, user_id)
);
create trigger weekly_moods_updated_at before update on public.weekly_moods
  for each row execute function public.set_updated_at();

-- Submits (or edits) the caller's full week: exactly 7 days, plus optional mood.
-- p_mood = null means "skip mood" and clears an earlier mood.
create function public.submit_week(
  p_week_id       uuid,
  p_days          jsonb,
  p_mood          smallint default null,
  p_mood_comment  text default null,
  p_mood_visible  boolean default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_week  public.weeks;
  v_days  int;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  select * into v_week from public.weeks where id = p_week_id;
  if v_week.id is null or not public.is_club_member(v_week.club_id) then
    raise exception 'Week not found' using errcode = 'P0002';
  end if;
  if now() < v_week.opens_at or now() >= v_week.closes_at then
    raise exception 'This week is not open for submissions' using errcode = 'P0001';
  end if;

  if jsonb_typeof(p_days) is distinct from 'array' or jsonb_array_length(p_days) <> 7 then
    raise exception 'Provide availability for all 7 days' using errcode = '22023';
  end if;
  select count(distinct (d ->> 'day')::int) into v_days
  from jsonb_array_elements(p_days) d
  where (d ->> 'day')::int between 1 and 7
    and d ->> 'state' in ('available', 'maybe', 'unavailable');
  if v_days <> 7 then
    raise exception 'Each day 1-7 needs exactly one valid state' using errcode = '22023';
  end if;

  insert into public.weekly_availability (week_id, user_id, day, state)
  select p_week_id, v_uid, (d ->> 'day')::smallint, (d ->> 'state')::public.availability_state
  from jsonb_array_elements(p_days) d
  on conflict (week_id, user_id, day) do update
    set state = excluded.state
    where public.weekly_availability.state is distinct from excluded.state;

  if p_mood is null then
    delete from public.weekly_moods where week_id = p_week_id and user_id = v_uid;
  else
    insert into public.weekly_moods (week_id, user_id, score, comment, is_visible)
    values (
      p_week_id, v_uid, p_mood, nullif(btrim(p_mood_comment), ''),
      coalesce(
        p_mood_visible,
        (select m.mood_visible_default from public.club_members m
          where m.club_id = v_week.club_id and m.user_id = v_uid),
        true
      )
    )
    on conflict (week_id, user_id) do update
      set score = excluded.score, comment = excluded.comment, is_visible = excluded.is_visible;
  end if;
end;
$$;

-- Aggregates for a week. Hidden moods are counted but never exposed individually.
create function public.compute_week_summary(p_week_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with w as (
    select * from public.weeks where id = p_week_id
  ),
  roster as (
    select m.user_id, m.status, p.first_name, p.last_name
    from public.club_members m
    join w on w.club_id = m.club_id
    join public.profiles p on p.id = m.user_id
    where m.status in ('active', 'paused')
  ),
  submitted as (
    select distinct a.user_id from public.weekly_availability a where a.week_id = p_week_id
  ),
  days as (
    select d.day,
           count(*) filter (where a.state = 'available')   as available,
           count(*) filter (where a.state = 'maybe')       as maybe,
           count(*) filter (where a.state = 'unavailable') as unavailable
    from generate_series(1, 7) as d(day)
    left join public.weekly_availability a on a.week_id = p_week_id and a.day = d.day
    group by d.day
  ),
  best as (
    select max(available) as top from days
  ),
  moods as (
    select score from public.weekly_moods where week_id = p_week_id
  )
  select jsonb_build_object(
    'week_id', p_week_id,
    'member_count', (select count(*) from roster),
    'submitted_count', (select count(*) from submitted s join roster r using (user_id)),
    'days', (select jsonb_agg(jsonb_build_object(
                'day', day, 'available', available, 'maybe', maybe, 'unavailable', unavailable
              ) order by day) from days),
    'top_days', coalesce((
        select jsonb_agg(day order by maybe desc, day)
        from days, best where best.top > 0 and days.available = best.top
      ), '[]'::jsonb),
    'missing', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'user_id', r.user_id, 'first_name', r.first_name, 'last_name', r.last_name
               ) order by r.first_name, r.last_name)
        from roster r
        where r.status = 'active' and r.user_id not in (select user_id from submitted)
      ), '[]'::jsonb),
    'mood', jsonb_build_object(
        'count', (select count(*) from moods),
        'average', (select round(avg(score)::numeric, 1) from moods),
        'distribution', (select jsonb_object_agg(s, (select count(*) from moods where score = s))
                         from generate_series(1, 5) s)
      )
  )
  from w;
$$;

create function public.week_summary(p_week_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.can_access_week(p_week_id) then
    raise exception 'Week not found' using errcode = 'P0002';
  end if;
  return public.compute_week_summary(p_week_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Organizer rotation
-- ---------------------------------------------------------------------------
create table public.organizer_rotation (
  club_id     uuid not null references public.clubs (id) on delete cascade,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  position    int not null check (position > 0),
  eligible    boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (club_id, user_id),
  constraint organizer_rotation_position_key unique (club_id, position) deferrable initially deferred
);
create trigger organizer_rotation_updated_at before update on public.organizer_rotation
  for each row execute function public.set_updated_at();

create table public.organizer_assignments (
  id                 uuid primary key default gen_random_uuid(),
  club_id            uuid not null references public.clubs (id) on delete cascade,
  week_id            uuid not null unique references public.weeks (id) on delete cascade,
  user_id            uuid not null references public.profiles (id) on delete cascade,
  -- Who the rotation picked (drives the rotation pointer; overrides keep it).
  rotation_user_id   uuid references public.profiles (id) on delete set null,
  rotation_position  int,
  source             public.assignment_source not null,
  status             public.assignment_status not null default 'assigned',
  assigned_by        uuid references public.profiles (id) on delete set null,
  note               text check (note is null or char_length(note) <= 280),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index organizer_assignments_club_idx on public.organizer_assignments (club_id);
create trigger organizer_assignments_updated_at before update on public.organizer_assignments
  for each row execute function public.set_updated_at();

-- New active/paused members join the end of the rotation automatically.
create function public.add_member_to_rotation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status in ('active', 'paused') then
    perform pg_advisory_xact_lock(hashtext('rotation:' || new.club_id::text));
    insert into public.organizer_rotation (club_id, user_id, position)
    select new.club_id, new.user_id,
           coalesce((select max(position) from public.organizer_rotation where club_id = new.club_id), 0) + 1
    on conflict (club_id, user_id) do nothing;
  end if;
  return new;
end;
$$;

create trigger club_members_rotation
  after insert or update of status on public.club_members
  for each row execute function public.add_member_to_rotation();

-- Backfill existing members (ordered by seniority).
insert into public.organizer_rotation (club_id, user_id, position)
select club_id, user_id,
       row_number() over (partition by club_id order by member_since, created_at)
from public.club_members
where status in ('active', 'paused')
on conflict (club_id, user_id) do nothing;

-- Next eligible member after a rotation position (wrapping around).
create function public.next_in_rotation(p_club_id uuid, p_after_position int)
returns table (user_id uuid, rotation_position int)
language sql
stable
security definer
set search_path = ''
as $$
  select r.user_id, r.position
  from public.organizer_rotation r
  join public.club_members m on m.club_id = r.club_id and m.user_id = r.user_id
  where r.club_id = p_club_id and r.eligible and m.status = 'active'
  order by (r.position <= coalesce(p_after_position, 0)), r.position
  limit 1;
$$;

-- Rotation pointer: position of whoever the rotation picked most recently before the given week.
create function public.rotation_pointer(p_club_id uuid, p_before date)
returns int
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select coalesce(r.position, a.rotation_position)
       from public.organizer_assignments a
       join public.weeks w on w.id = a.week_id
       left join public.organizer_rotation r on r.club_id = a.club_id and r.user_id = a.rotation_user_id
      where a.club_id = p_club_id and w.week_start < p_before and a.rotation_user_id is not null
      order by w.week_start desc
      limit 1),
    0);
$$;

-- Idempotent: returns the existing assignment or creates one from the rotation.
create function public.assign_organizer(p_week_id uuid)
returns public.organizer_assignments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_week   public.weeks;
  v_result public.organizer_assignments;
  v_pick   record;
begin
  select * into v_result from public.organizer_assignments where week_id = p_week_id;
  if found then
    return v_result;
  end if;

  select * into v_week from public.weeks where id = p_week_id;
  if v_week.id is null then
    raise exception 'Unknown week %', p_week_id;
  end if;

  select * into v_pick
  from public.next_in_rotation(v_week.club_id, public.rotation_pointer(v_week.club_id, v_week.week_start));
  if v_pick.user_id is null then
    return null; -- nobody eligible
  end if;

  insert into public.organizer_assignments (club_id, week_id, user_id, rotation_user_id, rotation_position, source)
  values (v_week.club_id, p_week_id, v_pick.user_id, v_pick.user_id, v_pick.rotation_position, 'rotation')
  on conflict (week_id) do nothing;

  select * into v_result from public.organizer_assignments where week_id = p_week_id;
  return v_result;
end;
$$;

-- Projected organizers for the next p_count weeks after the current one.
create function public.preview_rotation(p_club_id uuid, p_count int default 4)
returns table (week_start date, user_id uuid, assigned boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_week    date;
  v_pointer int;
  v_existing public.organizer_assignments;
  v_pick    record;
begin
  if not public.is_club_member(p_club_id) then
    raise exception 'Not a member' using errcode = '42501';
  end if;
  v_week := public.club_week_start(p_club_id);
  v_pointer := public.rotation_pointer(p_club_id, v_week + 7);

  for i in 1 .. least(greatest(p_count, 0), 12) loop
    week_start := v_week + 7 * i;
    select a.* into v_existing
    from public.organizer_assignments a join public.weeks w on w.id = a.week_id
    where w.club_id = p_club_id and w.week_start = preview_rotation.week_start;

    if v_existing.id is not null then
      user_id := v_existing.user_id;
      assigned := true;
      if v_existing.rotation_position is not null then
        v_pointer := coalesce(
          (select r.position from public.organizer_rotation r
            where r.club_id = p_club_id and r.user_id = v_existing.rotation_user_id),
          v_existing.rotation_position);
      end if;
    else
      select * into v_pick from public.next_in_rotation(p_club_id, v_pointer);
      exit when v_pick.user_id is null;
      user_id := v_pick.user_id;
      assigned := false;
      v_pointer := v_pick.rotation_position;
    end if;
    return next;
    v_existing := null;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Notification queue (in-app rows now; push/email delivery in Phase 4)
-- ---------------------------------------------------------------------------
create table public.notifications (
  id          uuid primary key default gen_random_uuid(),
  club_id     uuid not null references public.clubs (id) on delete cascade,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  category    text not null check (category in (
                'availability_open', 'availability_reminder', 'organizer_assigned',
                'organizer_summary', 'organizer_replacement', 'event_created', 'event_updated',
                'event_cancelled', 'event_reminder', 'monthly_table_reminder', 'chat_message',
                'announcement')),
  title       text not null check (char_length(title) <= 120),
  body        text not null default '' check (char_length(body) <= 500),
  url         text check (url is null or url like '/%'),
  dedupe_key  text not null,
  read_at     timestamptz,
  created_at  timestamptz not null default now(),
  unique (user_id, dedupe_key)
);
create index notifications_user_created_idx on public.notifications (user_id, created_at desc);

-- Internal: enqueue one notification per recipient; duplicates are ignored.
create function public.enqueue_notifications(
  p_club_id    uuid,
  p_user_ids   uuid[],
  p_category   text,
  p_title      text,
  p_body       text,
  p_url        text,
  p_dedupe_key text
)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count int;
begin
  insert into public.notifications (club_id, user_id, category, title, body, url, dedupe_key)
  select p_club_id, u, p_category, p_title, coalesce(p_body, ''), p_url, p_dedupe_key
  from unnest(p_user_ids) as u
  where u is not null
  on conflict (user_id, dedupe_key) do nothing;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create function public.active_member_ids(p_club_id uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(user_id), '{}') from public.club_members
  where club_id = p_club_id and status = 'active';
$$;

-- ---------------------------------------------------------------------------
-- Organizer actions (RPC)
-- ---------------------------------------------------------------------------
create function public.override_organizer(p_week_id uuid, p_user_id uuid)
returns public.organizer_assignments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_week   public.weeks;
  v_result public.organizer_assignments;
begin
  select * into v_week from public.weeks where id = p_week_id;
  if v_week.id is null or not public.is_club_admin(v_week.club_id) then
    raise exception 'Administrator role required' using errcode = '42501';
  end if;
  if now() >= v_week.closes_at then
    raise exception 'This week is already over' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.club_members
                 where club_id = v_week.club_id and user_id = p_user_id and status = 'active') then
    raise exception 'Organizer must be an active member' using errcode = 'P0001';
  end if;

  insert into public.organizer_assignments (club_id, week_id, user_id, source, assigned_by)
  values (v_week.club_id, p_week_id, p_user_id, 'override', (select auth.uid()))
  on conflict (week_id) do update
    set user_id = excluded.user_id, source = 'override', status = 'assigned',
        assigned_by = excluded.assigned_by, note = null
  returning * into v_result;

  perform public.enqueue_notifications(
    v_week.club_id, array[p_user_id], 'organizer_assigned',
    'You''re organizing this week', 'An administrator assigned you as organizer for the week of '
      || to_char(v_week.week_start, 'DD Mon') || '.',
    '/rotation', 'organizer_assigned:' || v_week.week_start || ':' || p_user_id);
  return v_result;
end;
$$;

create function public.request_organizer_replacement(p_week_id uuid, p_note text default null)
returns public.organizer_assignments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_week   public.weeks;
  v_result public.organizer_assignments;
  v_name   text;
begin
  select w.* into v_week from public.weeks w where w.id = p_week_id;
  update public.organizer_assignments
     set status = 'replacement_requested', note = nullif(btrim(p_note), '')
   where week_id = p_week_id and user_id = v_uid and status = 'assigned'
     and now() < v_week.closes_at
  returning * into v_result;
  if v_result.id is null then
    raise exception 'You are not the organizer of this week' using errcode = 'P0001';
  end if;

  select btrim(first_name || ' ' || last_name) into v_name from public.profiles where id = v_uid;
  perform public.enqueue_notifications(
    v_week.club_id, array_remove(public.active_member_ids(v_week.club_id), v_uid), 'organizer_replacement',
    'Organizer needed', coalesce(nullif(v_name, ''), 'This week''s organizer') || ' can''t organize the week of '
      || to_char(v_week.week_start, 'DD Mon') || '. Can you take over?',
    '/rotation', 'organizer_replacement:' || v_week.week_start || ':' || v_uid);
  return v_result;
end;
$$;

create function public.take_over_organizer(p_week_id uuid)
returns public.organizer_assignments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid      uuid := (select auth.uid());
  v_previous uuid;
  v_week     public.weeks;
  v_result   public.organizer_assignments;
begin
  select * into v_week from public.weeks where id = p_week_id;
  if v_week.id is null or not exists (
       select 1 from public.club_members
       where club_id = v_week.club_id and user_id = v_uid and status = 'active') then
    raise exception 'Only active members can take over' using errcode = '42501';
  end if;

  select user_id into v_previous from public.organizer_assignments where week_id = p_week_id for update;
  update public.organizer_assignments
     set user_id = v_uid, source = 'swap', status = 'assigned', assigned_by = v_uid, note = null
   where week_id = p_week_id and status = 'replacement_requested' and user_id <> v_uid
     and now() < v_week.closes_at
  returning * into v_result;
  if v_result.id is null then
    raise exception 'No replacement is needed for this week' using errcode = 'P0001';
  end if;

  perform public.enqueue_notifications(
    v_week.club_id, array[v_previous], 'organizer_replacement', 'Replacement found',
    'Someone took over organizing the week of ' || to_char(v_week.week_start, 'DD Mon') || '.',
    '/rotation', 'organizer_replaced:' || v_week.week_start || ':' || v_uid);
  return v_result;
end;
$$;

-- Admin: reorder the rotation. p_user_ids must list exactly the current rotation members.
create function public.set_rotation_order(p_club_id uuid, p_user_ids uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_club_admin(p_club_id) then
    raise exception 'Administrator role required' using errcode = '42501';
  end if;
  if (select array_agg(user_id order by user_id) from public.organizer_rotation where club_id = p_club_id)
     is distinct from (select array_agg(u order by u) from (select distinct unnest(p_user_ids) u) x)
     or cardinality(p_user_ids) <> (select count(*) from public.organizer_rotation where club_id = p_club_id) then
    raise exception 'The new order must contain every rotation member exactly once' using errcode = '22023';
  end if;

  update public.organizer_rotation r
     set position = x.ord
    from unnest(p_user_ids) with ordinality as x(uid, ord)
   where r.club_id = p_club_id and r.user_id = x.uid;
end;
$$;

-- Member-callable: makes sure this and next week exist and this week has its
-- organizer (catch-up if the scheduler hasn't run yet). Idempotent.
create function public.ensure_current_week(p_club_id uuid)
returns public.weeks
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_week public.weeks;
  v_ws   date;
begin
  if not public.is_club_member(p_club_id) then
    raise exception 'Not a member' using errcode = '42501';
  end if;
  v_ws := public.club_week_start(p_club_id);
  v_week := public.ensure_week(p_club_id, v_ws);
  perform public.ensure_week(p_club_id, v_ws + 7);
  if now() >= v_week.opens_at then
    perform public.assign_organizer(v_week.id);
  end if;
  return v_week;
end;
$$;

-- ---------------------------------------------------------------------------
-- Scheduler. pg_cron calls run_scheduled_jobs() every 15 minutes. Each step
-- claims (club, job, period) in scheduled_job_runs inside the same transaction
-- as its work, so steps run at most once and a failed step retries next tick.
-- ---------------------------------------------------------------------------
create table public.scheduled_job_runs (
  club_id     uuid not null references public.clubs (id) on delete cascade,
  job_key     text not null,
  period_key  text not null,
  ran_at      timestamptz not null default now(),
  result      jsonb,
  primary key (club_id, job_key, period_key)
);

create function public.claim_job(p_club_id uuid, p_job_key text, p_period_key text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count int;
begin
  insert into public.scheduled_job_runs (club_id, job_key, period_key)
  values (p_club_id, p_job_key, p_period_key)
  on conflict do nothing;
  get diagnostics v_count = row_count;
  return v_count = 1;
end;
$$;

create function public.day_name(p_day int)
returns text
language sql
immutable
set search_path = ''
as $$
  select (array['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'])[p_day];
$$;

create function public.run_club_jobs(p_club_id uuid, p_now timestamptz)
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
        'You''re this week''s organizer. Check availability on Wednesday and plan the gathering.',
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
          || ' members responded. Time to plan the gathering!',
        '/availability', 'organizer_summary:' || v_ws);
    end if;
    v_done := array_append(v_done, 'organizer_summary');
  end if;

  return jsonb_build_object('club_id', p_club_id, 'week_start', v_ws, 'ran', to_jsonb(v_done));
end;
$$;

create function public.run_scheduled_jobs(p_now timestamptz default now())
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
      v_results := v_results || public.run_club_jobs(v_club, p_now);
    exception when others then
      -- One club's failure must not block the others; its claims roll back and retry next tick.
      v_results := v_results || jsonb_build_object('club_id', v_club, 'error', sqlerrm);
      raise warning 'run_club_jobs(%) failed: %', v_club, sqlerrm;
    end;
  end loop;
  return v_results;
end;
$$;

-- ---------------------------------------------------------------------------
-- pg_cron schedule (UTC cron; local times are handled inside the jobs).
-- ---------------------------------------------------------------------------
create extension if not exists pg_cron with schema pg_catalog;
select cron.schedule('ganggang-scheduler', '*/15 * * * *', 'select public.run_scheduled_jobs()');

-- ---------------------------------------------------------------------------
-- Realtime: live matrix and organizer updates (RLS applies to subscribers).
-- ---------------------------------------------------------------------------
alter publication supabase_realtime add table
  public.weekly_availability, public.weekly_moods, public.organizer_assignments, public.notifications;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke all on public.weeks, public.weekly_availability, public.weekly_moods, public.organizer_rotation,
  public.organizer_assignments, public.notifications, public.scheduled_job_runs
  from anon, authenticated;

grant select on public.weeks, public.weekly_availability, public.weekly_moods,
  public.organizer_rotation, public.organizer_assignments, public.notifications to authenticated;
grant update (eligible) on public.organizer_rotation to authenticated;
grant update (read_at) on public.notifications to authenticated;

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
alter table public.weeks                 enable row level security;
alter table public.weekly_availability   enable row level security;
alter table public.weekly_moods          enable row level security;
alter table public.organizer_rotation    enable row level security;
alter table public.organizer_assignments enable row level security;
alter table public.notifications         enable row level security;
alter table public.scheduled_job_runs    enable row level security; -- no policies: server only

create policy "members read weeks" on public.weeks
  for select to authenticated using (public.is_club_member(club_id));

create policy "members read availability" on public.weekly_availability
  for select to authenticated using (public.can_access_week(week_id));

create policy "read own and visible moods" on public.weekly_moods
  for select to authenticated
  using (user_id = (select auth.uid()) or (is_visible and public.can_access_week(week_id)));

create policy "members read rotation" on public.organizer_rotation
  for select to authenticated using (public.is_club_member(club_id));
create policy "admins update rotation" on public.organizer_rotation
  for update to authenticated
  using (public.is_club_admin(club_id)) with check (public.is_club_admin(club_id));

create policy "members read assignments" on public.organizer_assignments
  for select to authenticated using (public.is_club_member(club_id));

create policy "read own notifications" on public.notifications
  for select to authenticated using (user_id = (select auth.uid()));
create policy "mark own notifications read" on public.notifications
  for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- Function privileges (see core migration: PUBLIC gets EXECUTE by default).
-- ---------------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function
  public.is_club_member(uuid),
  public.is_club_admin(uuid),
  public.shares_club_with(uuid),
  public.can_read_avatar_folder(text),
  public.accept_invitation(),
  public.can_access_week(uuid),
  public.club_week_start(uuid, timestamptz),
  public.ensure_current_week(uuid),
  public.submit_week(uuid, jsonb, smallint, text, boolean),
  public.week_summary(uuid),
  public.preview_rotation(uuid, int),
  public.override_organizer(uuid, uuid),
  public.request_organizer_replacement(uuid, text),
  public.take_over_organizer(uuid),
  public.set_rotation_order(uuid, uuid[])
to authenticated;
