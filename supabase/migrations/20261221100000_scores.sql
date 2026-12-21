-- Member scores: +10 per event attended, +20 per organized week, -20 per failed week.
--
-- Attendance: members tap "I'm here" during an event (from 1 h before it starts until 1 h after
-- it ends). The next morning the organizer is asked "Who came?" and can fix the list; that locks
-- it. Otherwise it locks 48 h after the event ends. Locked lists turn into points.
-- Organizing: a week counts as organized when the week's organizer had an event that week
-- (not cancelled) where at least 2 other people were there; otherwise it failed. Settled on the
-- Thursday after the week ends, so Sunday events have had their 48 h.
-- Every point change is a row in points_ledger (automatic or by an admin, with a reason), so
-- nothing is overwritten. Counting starts at club_settings.scores_since (the day this shipped).

-- 1. Tables ---------------------------------------------------------------------------------------

alter table public.club_settings add column scores_since date not null default current_date;

alter table public.events
  add column attendance_confirmed_at timestamptz,
  add column attendance_settled_at timestamptz;
grant select (attendance_confirmed_at, attendance_settled_at) on public.events to authenticated;

create table public.event_checkins (
  event_id   uuid not null references public.events (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  club_id    uuid not null references public.clubs (id) on delete cascade,
  source     text not null default 'self' check (source in ('self', 'organizer')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (event_id, user_id)
);
create index event_checkins_user_idx on public.event_checkins (user_id);
create trigger event_checkins_updated_at before update on public.event_checkins
  for each row execute function public.set_updated_at();

create table public.points_ledger (
  id         uuid primary key default gen_random_uuid(),
  club_id    uuid not null references public.clubs (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  kind       text not null check (kind in ('attended', 'organized', 'failed')),
  delta      int not null check (delta <> 0 and delta between -1000 and 1000),
  event_id   uuid references public.events (id) on delete set null,
  week_id    uuid references public.weeks (id) on delete set null,
  source     text not null check (source in ('auto', 'admin')),
  reason     text not null default '' check (char_length(reason) <= 200),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index points_ledger_member_idx on public.points_ledger (club_id, user_id);
-- Automatic points are given once: per person per event, and per week.
create unique index points_ledger_auto_attended on public.points_ledger (event_id, user_id)
  where source = 'auto' and kind = 'attended';
create unique index points_ledger_auto_week on public.points_ledger (week_id)
  where source = 'auto' and kind in ('organized', 'failed');
create trigger points_ledger_updated_at before update on public.points_ledger
  for each row execute function public.set_updated_at();

alter table public.event_checkins enable row level security;
alter table public.points_ledger enable row level security;
grant select on public.event_checkins, public.points_ledger to authenticated;
-- Writes go through the functions below (no insert/update/delete grants or policies).
create policy "club members read check-ins" on public.event_checkins
  for select to authenticated using (public.is_club_member(club_id));
create policy "club members read points" on public.points_ledger
  for select to authenticated using (public.is_club_member(club_id));

alter publication supabase_realtime add table public.event_checkins;

-- 2. Helpers --------------------------------------------------------------------------------------

/** When the attendance list of an event locks by itself. */
create function public.attendance_lock_at(p_event public.events)
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select public.event_end(p_event) + interval '48 hours';
$$;

/** Turns a locked attendance list into points (once). */
create function public.settle_event_attendance(p_event_id uuid, p_now timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event public.events;
  v_since date;
begin
  select * into v_event from public.events where id = p_event_id for update;
  if not found or v_event.attendance_settled_at is not null then return; end if;
  select s.scores_since into v_since from public.club_settings s where s.club_id = v_event.club_id;

  if v_event.status = 'scheduled'
     and (v_event.starts_at at time zone (select c.timezone from public.clubs c where c.id = v_event.club_id))::date >= coalesce(v_since, current_date) then
    insert into public.points_ledger (club_id, user_id, kind, delta, event_id, source, reason)
    select v_event.club_id, c.user_id, 'attended', 1, v_event.id, 'auto', v_event.title
      from public.event_checkins c
      join public.club_members m on m.club_id = v_event.club_id and m.user_id = c.user_id
     where c.event_id = v_event.id
    on conflict do nothing;
  end if;
  update public.events set attendance_settled_at = p_now where id = v_event.id;
end;
$$;

-- 3. Member actions -------------------------------------------------------------------------------

/** "I'm here": from 1 h before the event starts until 1 h after it ends, until the list locks. */
create function public.check_in(p_event_id uuid, p_here boolean default true)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_event public.events;
begin
  select * into v_event from public.events where id = p_event_id;
  if not found or not coalesce(public.is_club_member(v_event.club_id), false) then
    raise exception 'Event not found' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.club_members m
                  where m.club_id = v_event.club_id and m.user_id = v_uid and m.status in ('active', 'paused')) then
    raise exception 'Only club members can check in' using errcode = '42501';
  end if;
  if v_event.status <> 'scheduled' then
    raise exception 'This event was cancelled' using errcode = 'P0001';
  end if;
  if v_event.attendance_confirmed_at is not null or v_event.attendance_settled_at is not null then
    raise exception 'The list of who came is already final' using errcode = 'P0001';
  end if;
  if now() < v_event.starts_at - interval '1 hour' then
    raise exception 'Check-in opens 1 hour before the event starts' using errcode = 'P0001';
  end if;
  if now() > public.event_end(v_event) + interval '1 hour' then
    raise exception 'Check-in has closed' using errcode = 'P0001';
  end if;

  if p_here then
    insert into public.event_checkins (event_id, user_id, club_id, source)
    values (v_event.id, v_uid, v_event.club_id, 'self')
    on conflict (event_id, user_id) do nothing;
  else
    delete from public.event_checkins where event_id = v_event.id and user_id = v_uid;
  end if;
end;
$$;

/** The organizer (or an admin) says who came. Final: the points are given right away. */
create function public.confirm_attendance(p_event_id uuid, p_user_ids uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_event public.events;
begin
  select * into v_event from public.events where id = p_event_id for update;
  if not found or not coalesce(public.is_club_member(v_event.club_id), false) then
    raise exception 'Event not found' using errcode = 'P0002';
  end if;
  if not (v_event.organizer_id is not distinct from v_uid
          or coalesce(public.is_club_admin(v_event.club_id), false)) then
    raise exception 'Only the organizer or an admin can confirm who came' using errcode = '42501';
  end if;
  if v_event.status <> 'scheduled' then
    raise exception 'This event was cancelled' using errcode = 'P0001';
  end if;
  if now() < v_event.starts_at then
    raise exception 'You can confirm who came once the event has started' using errcode = 'P0001';
  end if;
  if v_event.attendance_confirmed_at is not null or v_event.attendance_settled_at is not null then
    raise exception 'The list of who came is already final' using errcode = 'P0001';
  end if;

  delete from public.event_checkins
   where event_id = v_event.id and user_id <> all (coalesce(p_user_ids, '{}'));
  insert into public.event_checkins (event_id, user_id, club_id, source)
  select v_event.id, m.user_id, v_event.club_id, 'organizer'
    from public.club_members m
   where m.club_id = v_event.club_id and m.user_id = any (coalesce(p_user_ids, '{}'))
  on conflict (event_id, user_id) do nothing;

  update public.events set attendance_confirmed_at = now() where id = v_event.id;
  perform public.settle_event_attendance(v_event.id, now());
end;
$$;

/** Scores of everyone in the club. Totals never go below 0. */
create function public.club_scores(p_club_id uuid)
returns table (user_id uuid, attended int, organized int, failed int, points int)
language sql
stable
security definer
set search_path = ''
as $$
  with sums as (
    select m.user_id,
           greatest(0, coalesce(sum(l.delta) filter (where l.kind = 'attended'), 0))::int  as attended,
           greatest(0, coalesce(sum(l.delta) filter (where l.kind = 'organized'), 0))::int as organized,
           greatest(0, coalesce(sum(l.delta) filter (where l.kind = 'failed'), 0))::int    as failed
      from public.club_members m
      left join public.points_ledger l on l.club_id = m.club_id and l.user_id = m.user_id
     where m.club_id = p_club_id and coalesce(public.is_club_member(p_club_id), false)
     group by m.user_id
  )
  select s.user_id, s.attended, s.organized, s.failed,
         greatest(0, s.attended * 10 + s.organized * 20 - s.failed * 20)::int
    from sums s;
$$;

/** Admins set someone's numbers; the difference is saved as a change with a reason. */
create function public.set_member_score(
  p_club_id uuid, p_user_id uuid, p_attended int, p_organized int, p_failed int, p_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cur record;
  v_reason text := left(coalesce(nullif(btrim(p_reason), ''), 'Changed by admin'), 200);
begin
  if not coalesce(public.is_club_admin(p_club_id), false) then
    raise exception 'Only admins can change scores' using errcode = '42501';
  end if;
  if least(p_attended, p_organized, p_failed) < 0 or greatest(p_attended, p_organized, p_failed) > 1000 then
    raise exception 'Numbers must be between 0 and 1000' using errcode = '22023';
  end if;
  select * into v_cur from public.club_scores(p_club_id) s where s.user_id = p_user_id;
  if not found then
    raise exception 'Member not found' using errcode = 'P0002';
  end if;
  insert into public.points_ledger (club_id, user_id, kind, delta, source, reason, created_by)
  select p_club_id, p_user_id, k, d, 'admin', v_reason, auth.uid()
    from (values ('attended', p_attended - v_cur.attended),
                 ('organized', p_organized - v_cur.organized),
                 ('failed', p_failed - v_cur.failed)) as x(k, d)
   where d <> 0;
end;
$$;

-- 4. Scheduled job --------------------------------------------------------------------------------

create function public.run_score_jobs(p_club_id uuid, p_now timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tz     text := (select c.timezone from public.clubs c where c.id = p_club_id);
  v_since  date;
  v_event  public.events;
  v_row    record;
  v_due    timestamptz;
  v_asked  int := 0;
  v_events int := 0;
  v_weeks  int := 0;
  v_ok     boolean;
begin
  select s.scores_since into v_since from public.club_settings s where s.club_id = p_club_id;
  v_since := coalesce(v_since, current_date);

  for v_event in
    select * from public.events e
     where e.club_id = p_club_id and e.status = 'scheduled' and e.attendance_settled_at is null
       and (e.starts_at at time zone v_tz)::date >= v_since
       and e.starts_at <= p_now
  loop
    -- "Who came?" to the organizer at 10:00 the day after it ends.
    v_due := ((((public.event_end(v_event) at time zone v_tz)::date) + 1) + time '10:00') at time zone v_tz;
    if v_event.organizer_id is not null and v_event.attendance_confirmed_at is null
       and p_now >= v_due and p_now < public.attendance_lock_at(v_event)
       and public.claim_job(p_club_id, 'attendance_ask', v_event.id::text) then
      perform public.enqueue_notifications(
        p_club_id, array[v_event.organizer_id], 'organizer_summary',
        'Who came to ' || v_event.title || '?',
        'Tick who was there so they get their points. If you don''t, check-ins count.',
        '/events/' || v_event.id, 'attendance_ask:' || v_event.id);
      v_asked := v_asked + 1;
    end if;
    if p_now >= public.attendance_lock_at(v_event) then
      perform public.settle_event_attendance(v_event.id, p_now);
      v_events := v_events + 1;
    end if;
  end loop;

  -- Weeks that ended at least 3 days ago: organized or failed.
  for v_row in
    select w.id as week_id, w.week_start, a.user_id
      from public.weeks w
      join public.organizer_assignments a on a.week_id = w.id
     where w.club_id = p_club_id and w.week_start >= v_since
       and p_now >= w.closes_at + interval '3 days'
       and not exists (select 1 from public.points_ledger l
                        where l.week_id = w.id and l.source = 'auto' and l.kind in ('organized', 'failed'))
  loop
    if not public.claim_job(p_club_id, 'organizer_score', v_row.week_id::text) then continue; end if;
    v_ok := exists (
      select 1 from public.events e
       where e.club_id = p_club_id and e.week_start = v_row.week_start and e.status = 'scheduled'
         and e.organizer_id = v_row.user_id and e.starts_at <= p_now
         and (select count(*) from public.event_checkins c
               where c.event_id = e.id and c.user_id <> v_row.user_id) >= 2);
    insert into public.points_ledger (club_id, user_id, kind, delta, week_id, source, reason)
    values (p_club_id, v_row.user_id, case when v_ok then 'organized' else 'failed' end, 1,
            v_row.week_id, 'auto', 'Week of ' || to_char(v_row.week_start, 'DD Mon'))
    on conflict do nothing;
    v_weeks := v_weeks + 1;
  end loop;

  return jsonb_build_object('asked', v_asked, 'settled_events', v_events, 'settled_weeks', v_weeks);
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
                                 || jsonb_build_object('events', public.run_event_jobs(v_club, p_now),
                                                       'reminders', public.run_reminder_jobs(v_club, p_now),
                                                       'missed', public.run_missed_messages(v_club, p_now),
                                                       'chat', public.run_chat_jobs(v_club, p_now),
                                                       'scores', public.run_score_jobs(v_club, p_now)));
    exception when others then
      -- One club's failure must not block the others; its claims roll back and retry next tick.
      v_results := v_results || jsonb_build_object('club_id', v_club, 'error', sqlerrm);
      raise warning 'run_scheduled_jobs(%) failed: %', v_club, sqlerrm;
    end;
  end loop;
  return v_results;
end;
$$;

-- 5. Privileges -----------------------------------------------------------------------------------

revoke all on function public.attendance_lock_at(public.events) from public, anon, authenticated;
revoke all on function public.settle_event_attendance(uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.run_score_jobs(uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.run_scheduled_jobs(timestamptz) from public, anon, authenticated;
revoke all on function public.check_in(uuid, boolean) from public, anon;
revoke all on function public.confirm_attendance(uuid, uuid[]) from public, anon;
revoke all on function public.club_scores(uuid) from public, anon;
revoke all on function public.set_member_score(uuid, uuid, int, int, int, text) from public, anon;
grant execute on function public.check_in(uuid, boolean) to authenticated;
grant execute on function public.confirm_attendance(uuid, uuid[]) to authenticated;
grant execute on function public.club_scores(uuid) to authenticated;
grant execute on function public.set_member_score(uuid, uuid, int, int, int, text) to authenticated;
