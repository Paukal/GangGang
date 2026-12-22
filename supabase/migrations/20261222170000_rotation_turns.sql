-- Organizer turns of any length: 1–6 days or 1–24 weeks (admin setting, applies from the next turn).
--
-- organizer_assignments rows become turns (starts_on .. ends_on, inclusive). week_id stays: the week
-- the turn starts in. The RPCs that took a week id keep their signatures and accept either a turn id
-- or a week id (old app versions), resolved by resolve_turn().
--
-- Week turns (any number of weeks): one meet per turn, +20 / −20, same excuses as before.
-- Day turns: a meet isn't required and there's no penalty; organizing one is +10, and events
-- attended during a day turn are worth +5 instead of +10. Points per row live in
-- points_ledger.points (null = the usual 10 / 20).

-- 1. Setting -------------------------------------------------------------------------------------

alter table public.club_settings
  add column turn_unit text not null default 'week',
  add column turn_length integer not null default 1,
  add constraint club_settings_turn_check check (
    (turn_unit = 'day' and turn_length between 1 and 6)
    or (turn_unit = 'week' and turn_length between 1 and 24));

grant select (turn_unit, turn_length) on public.club_settings to authenticated;

-- 2. Turns ---------------------------------------------------------------------------------------

alter table public.organizer_assignments
  add column starts_on date,
  add column ends_on date,
  add column unit text not null default 'week' check (unit in ('day', 'week'));

update public.organizer_assignments a
   set starts_on = w.week_start, ends_on = w.week_start + 6
  from public.weeks w
 where w.id = a.week_id;

alter table public.organizer_assignments drop constraint if exists organizer_assignments_week_id_key;
drop index if exists public.organizer_assignments_week_id_key;

alter table public.organizer_assignments
  alter column starts_on set not null,
  alter column ends_on set not null,
  add constraint organizer_assignments_range check (ends_on >= starts_on);

create unique index organizer_assignments_turn_key on public.organizer_assignments (club_id, starts_on);
create index organizer_assignments_ends_idx on public.organizer_assignments (club_id, ends_on);

grant select (starts_on, ends_on, unit) on public.organizer_assignments to authenticated;

-- Rows written the old way (week_id only) become one-week turns.
create function public.organizer_turn_defaults()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.starts_on is null then
    select w.week_start into new.starts_on from public.weeks w where w.id = new.week_id;
  end if;
  if new.ends_on is null then
    new.ends_on := new.starts_on + case when new.unit = 'day' then 0 else 6 end;
  end if;
  return new;
end;
$$;

create trigger organizer_assignments_turn_defaults
  before insert on public.organizer_assignments
  for each row execute function public.organizer_turn_defaults();

-- Offers ("can you take over?") and volunteer requests belong to a turn.
alter table public.organizer_offers
  add column assignment_id uuid references public.organizer_assignments (id) on delete cascade;
update public.organizer_offers o set assignment_id = a.id
  from public.organizer_assignments a where a.week_id = o.week_id;
delete from public.organizer_offers where assignment_id is null;
alter table public.organizer_offers
  alter column assignment_id set not null,
  drop constraint if exists organizer_offers_week_id_user_id_key,
  add constraint organizer_offers_turn_user_key unique (assignment_id, user_id);
grant select (assignment_id) on public.organizer_offers to authenticated;

alter table public.organizer_volunteers
  add column assignment_id uuid references public.organizer_assignments (id) on delete cascade;
update public.organizer_volunteers v set assignment_id = a.id
  from public.organizer_assignments a where a.week_id = v.week_id;
delete from public.organizer_volunteers where assignment_id is null;
alter table public.organizer_volunteers
  alter column assignment_id set not null,
  drop constraint if exists organizer_volunteers_week_id_user_id_key,
  add constraint organizer_volunteers_turn_user_key unique (assignment_id, user_id);
grant select (assignment_id) on public.organizer_volunteers to authenticated;

-- Points: one organized/failed row per turn; per-row point value.
alter table public.points_ledger
  add column assignment_id uuid references public.organizer_assignments (id) on delete set null,
  add column points integer check (points between 0 and 100);
update public.points_ledger l set assignment_id = a.id
  from public.organizer_assignments a
 where a.week_id = l.week_id and l.source = 'auto' and l.kind in ('organized', 'failed');
drop index if exists public.points_ledger_auto_week;
create unique index points_ledger_auto_turn on public.points_ledger (assignment_id)
  where source = 'auto' and kind in ('organized', 'failed');
grant select (assignment_id, points) on public.points_ledger to authenticated;

-- "Tomas organized Bowling +10": organized rows carry their points in score.
alter table public.club_activity drop constraint club_activity_score_check;
alter table public.club_activity add constraint club_activity_score_check
  check (score between 1 and 5 or (kind = 'organized' and score in (10, 20)));

-- Weeks already scored keep their result.
insert into public.scheduled_job_runs (club_id, job_key, period_key)
select a.club_id, 'turn_score', a.id::text
  from public.organizer_assignments a
 where exists (select 1 from public.scheduled_job_runs j
                where j.club_id = a.club_id and j.job_key = 'organizer_score'
                  and j.period_key = a.week_id::text)
on conflict do nothing;

-- 3. Helpers -------------------------------------------------------------------------------------

-- Last day of a turn starting on p_start. Week turns end on a Sunday.
create function public.turn_end_date(p_unit text, p_length integer, p_start date)
returns date
language sql
immutable
set search_path = ''
as $$
  select case when p_unit = 'day' then p_start + greatest(p_length, 1) - 1
              else date_trunc('week', p_start)::date + 7 * greatest(p_length, 1) - 1 end;
$$;

-- Midnight after the turn's last day, club time.
create function public.turn_end_at(p_club_id uuid, p_ends_on date)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select ((p_ends_on + 1)::timestamp at time zone c.timezone) from public.clubs c where c.id = p_club_id;
$$;

-- "the week of 21 Dec", "21–23 Dec", "28 Dec – 17 Jan", "24 Dec".
create function public.turn_text(p_starts date, p_ends date)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_ends - p_starts = 6 and extract(isodow from p_starts) = 1
      then 'the week of ' || to_char(p_starts, 'FMDD Mon')
    when p_starts = p_ends then to_char(p_starts, 'FMDD Mon')
    when to_char(p_starts, 'YYYYMM') = to_char(p_ends, 'YYYYMM')
      then to_char(p_starts, 'FMDD') || '–' || to_char(p_ends, 'FMDD Mon')
    else to_char(p_starts, 'FMDD Mon') || ' – ' || to_char(p_ends, 'FMDD Mon') end;
$$;

create function public.current_turn(p_club_id uuid, p_day date)
returns public.organizer_assignments
language sql
stable
security definer
set search_path = ''
as $$
  select a.* from public.organizer_assignments a
   where a.club_id = p_club_id and a.starts_on <= p_day and a.ends_on >= p_day
   order by a.starts_on desc
   limit 1;
$$;

-- A turn id, or a week id (old app versions): the turn in that week running today, else its first.
create function public.resolve_turn(p_id uuid)
returns public.organizer_assignments
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_turn  public.organizer_assignments;
  v_today date;
begin
  select * into v_turn from public.organizer_assignments where id = p_id;
  if found then
    return v_turn;
  end if;
  select (now() at time zone c.timezone)::date into v_today
    from public.weeks w join public.clubs c on c.id = w.club_id where w.id = p_id;
  select a.* into v_turn
    from public.organizer_assignments a
    join public.weeks w on w.id = p_id and a.club_id = w.club_id
   where a.starts_on <= w.week_start + 6 and a.ends_on >= w.week_start
   order by (a.starts_on <= v_today and a.ends_on >= v_today) desc, a.starts_on
   limit 1;
  return v_turn;
end;
$$;

-- Creates the turn starting on p_start (rotation, kept turn or swap). Null if nobody is eligible.
create function public.create_turn(p_club_id uuid, p_start date)
returns public.organizer_assignments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result public.organizer_assignments;
  v_prev   public.organizer_assignments;
  v_unit   text;
  v_len    integer;
  v_end    date;
  v_next   date;
  v_tz     text;
  v_week   public.weeks;
  v_pick   record;
  v_owed   record;
begin
  select * into v_result from public.organizer_assignments where club_id = p_club_id and starts_on = p_start;
  if found then
    return v_result;
  end if;

  select coalesce(s.turn_unit, 'week'), coalesce(s.turn_length, 1), c.timezone
    into v_unit, v_len, v_tz
    from public.clubs c left join public.club_settings s on s.club_id = c.id
   where c.id = p_club_id;
  v_end := public.turn_end_date(v_unit, v_len, p_start);
  -- Don't run into a turn an admin already set further ahead.
  select min(starts_on) into v_next from public.organizer_assignments
   where club_id = p_club_id and starts_on > p_start;
  if v_next is not null and v_next <= v_end then
    v_end := v_next - 1;
  end if;
  v_week := public.ensure_week(p_club_id, date_trunc('week', p_start)::date);

  -- The previous week turn's organizer keeps the turn when there was no meet and it wasn't their
  -- fault (too few free people, or nobody took over). Once in a row; week turns only.
  select * into v_prev from public.organizer_assignments
   where club_id = p_club_id and ends_on = p_start - 1;
  if v_unit = 'week' and v_prev.id is not null and v_prev.unit = 'week' and not v_prev.kept_turn
     and not exists (select 1 from public.events e
                      where e.club_id = p_club_id and e.status = 'scheduled'
                        and e.organizer_id = v_prev.user_id
                        and (e.starts_at at time zone v_tz)::date between v_prev.starts_on and v_prev.ends_on)
     and (v_prev.status = 'replacement_requested' or public.organizer_excused(v_prev.id))
     and exists (select 1 from public.organizer_rotation r
                   join public.club_members m on m.club_id = r.club_id and m.user_id = r.user_id
                  where r.club_id = p_club_id and r.user_id = v_prev.user_id
                    and r.eligible and m.status = 'active') then
    insert into public.organizer_assignments
      (club_id, week_id, user_id, source, kept_turn, note, starts_on, ends_on, unit)
    values (p_club_id, v_week.id, v_prev.user_id, 'rotation', true, 'Kept their turn from last week',
            p_start, v_end, v_unit)
    on conflict (club_id, starts_on) do nothing;
  else
    select * into v_pick
      from public.next_in_rotation(p_club_id, public.rotation_pointer(p_club_id, p_start));
    if v_pick.user_id is null then
      return null;
    end if;

    -- Swap: someone who couldn't organize takes the turn of the person who covered for them.
    select a.id, a.skipped_by into v_owed
      from public.organizer_assignments a
      join public.club_members m on m.club_id = a.club_id and m.user_id = a.skipped_by and m.status = 'active'
      join public.organizer_rotation r on r.club_id = a.club_id and r.user_id = a.skipped_by and r.eligible
     where a.club_id = p_club_id and a.user_id = v_pick.user_id
       and a.skipped_by is not null and a.skipped_by <> a.user_id and not a.swap_settled
     order by a.created_at
     limit 1;

    if v_owed.id is not null then
      update public.organizer_assignments set swap_settled = true where id = v_owed.id;
      insert into public.organizer_assignments
        (club_id, week_id, user_id, rotation_user_id, rotation_position, source, note, starts_on, ends_on, unit)
      values (p_club_id, v_week.id, v_owed.skipped_by, v_pick.user_id, v_pick.rotation_position, 'swap',
              'Swapped turns', p_start, v_end, v_unit)
      on conflict (club_id, starts_on) do nothing;
    else
      insert into public.organizer_assignments
        (club_id, week_id, user_id, rotation_user_id, rotation_position, source, starts_on, ends_on, unit)
      values (p_club_id, v_week.id, v_pick.user_id, v_pick.user_id, v_pick.rotation_position, 'rotation',
              p_start, v_end, v_unit)
      on conflict (club_id, starts_on) do nothing;
    end if;
  end if;

  select * into v_result from public.organizer_assignments where club_id = p_club_id and starts_on = p_start;
  return v_result;
end;
$$;

-- The turn running on p_day, creating turns up to it. Gaps of whole weeks aren't filled in.
create function public.ensure_turn(p_club_id uuid, p_day date)
returns public.organizer_assignments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_turn  public.organizer_assignments;
  v_last  date;
  v_start date;
begin
  v_turn := public.current_turn(p_club_id, p_day);
  if v_turn.id is not null then
    return v_turn;
  end if;
  select max(ends_on) into v_last from public.organizer_assignments
   where club_id = p_club_id and ends_on < p_day;
  v_start := date_trunc('week', p_day)::date;
  if v_last is not null and v_last + 1 > v_start then
    v_start := v_last + 1;
  end if;
  for i in 1 .. 60 loop
    v_turn := public.create_turn(p_club_id, v_start);
    if v_turn.id is null then
      return null;
    end if;
    if v_turn.ends_on >= p_day then
      return v_turn;
    end if;
    v_start := v_turn.ends_on + 1;
  end loop;
  return null;
end;
$$;

-- Admin: how long a turn lasts. The running turn keeps its length; the next one uses this.
create function public.set_turn_length(p_club_id uuid, p_unit text, p_length integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not coalesce(public.is_club_admin(p_club_id), false) then
    raise exception 'Administrator role required' using errcode = '42501';
  end if;
  if not ((p_unit = 'day' and p_length between 1 and 6) or (p_unit = 'week' and p_length between 1 and 24)) then
    raise exception 'A turn lasts 1 to 6 days or 1 to 24 weeks' using errcode = '22023';
  end if;
  update public.club_settings set turn_unit = p_unit, turn_length = p_length where club_id = p_club_id;
end;
$$;

-- 4. Rotation ------------------------------------------------------------------------------------

create or replace function public.rotation_pointer(p_club_id uuid, p_before date)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select coalesce(r.position, a.rotation_position)
       from public.organizer_assignments a
       left join public.organizer_rotation r on r.club_id = a.club_id and r.user_id = a.rotation_user_id
      where a.club_id = p_club_id and a.starts_on < p_before and a.rotation_user_id is not null
      order by a.starts_on desc
      limit 1),
    0);
$$;

-- Kept for old callers (and tests): the turn starting the week, created if needed.
create or replace function public.assign_organizer(p_week_id uuid)
returns public.organizer_assignments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_week public.weeks;
begin
  select * into v_week from public.weeks where id = p_week_id;
  if v_week.id is null then
    raise exception 'Unknown week %', p_week_id;
  end if;
  return public.ensure_turn(v_week.club_id, v_week.week_start);
end;
$$;

create or replace function public.ensure_current_week(p_club_id uuid)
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
    perform public.ensure_turn(p_club_id,
      (now() at time zone (select c.timezone from public.clubs c where c.id = p_club_id))::date);
  end if;
  return v_week;
end;
$$;

-- Return type changes (turn end date), so it's dropped. week_start = the turn's first day.
drop function public.preview_rotation(uuid, integer);
create function public.preview_rotation(p_club_id uuid, p_count integer default 4)
returns table (week_start date, ends_on date, user_id uuid, assigned boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today    date;
  v_unit     text;
  v_len      integer;
  v_cur      public.organizer_assignments;
  v_start    date;
  v_pointer  integer;
  v_existing public.organizer_assignments;
  v_pick     record;
  v_end      date;
  v_next     date;
begin
  if not public.is_club_member(p_club_id) then
    raise exception 'Not a member' using errcode = '42501';
  end if;
  select (now() at time zone c.timezone)::date, coalesce(s.turn_unit, 'week'), coalesce(s.turn_length, 1)
    into v_today, v_unit, v_len
    from public.clubs c left join public.club_settings s on s.club_id = c.id
   where c.id = p_club_id;
  v_cur := public.current_turn(p_club_id, v_today);
  v_start := coalesce(v_cur.ends_on + 1, date_trunc('week', v_today)::date + 7);
  v_pointer := public.rotation_pointer(p_club_id, v_start);

  for i in 1 .. least(greatest(p_count, 0), 12) loop
    v_existing := null;
    select a.* into v_existing from public.organizer_assignments a
     where a.club_id = p_club_id and a.starts_on = v_start;
    if v_existing.id is not null then
      week_start := v_start;
      ends_on := v_existing.ends_on;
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
      v_end := public.turn_end_date(v_unit, v_len, v_start);
      select min(a.starts_on) into v_next from public.organizer_assignments a
       where a.club_id = p_club_id and a.starts_on > v_start;
      if v_next is not null and v_next <= v_end then
        v_end := v_next - 1;
      end if;
      week_start := v_start;
      ends_on := v_end;
      user_id := v_pick.user_id;
      assigned := false;
      v_pointer := v_pick.rotation_position;
    end if;
    return next;
    v_start := ends_on + 1;
  end loop;
end;
$$;

create or replace function public.override_organizer(p_week_id uuid, p_user_id uuid)
returns public.organizer_assignments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_a      public.organizer_assignments;
  v_week   public.weeks;
  v_result public.organizer_assignments;
begin
  v_a := public.resolve_turn(p_week_id);
  if v_a.id is null then
    -- A week without a turn yet (e.g. next week).
    select * into v_week from public.weeks where id = p_week_id;
    if v_week.id is null or not coalesce(public.is_club_admin(v_week.club_id), false) then
      raise exception 'Administrator role required' using errcode = '42501';
    end if;
    v_a := public.ensure_turn(v_week.club_id, v_week.week_start);
    if v_a.id is null then
      insert into public.organizer_assignments (club_id, week_id, user_id, source, assigned_by)
      values (v_week.club_id, v_week.id, p_user_id, 'override', (select auth.uid()))
      returning * into v_a;
    end if;
  end if;
  if not coalesce(public.is_club_admin(v_a.club_id), false) then
    raise exception 'Administrator role required' using errcode = '42501';
  end if;
  if now() >= public.turn_end_at(v_a.club_id, v_a.ends_on) then
    raise exception 'This turn is already over' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.club_members
                 where club_id = v_a.club_id and user_id = p_user_id and status = 'active') then
    raise exception 'Organizer must be an active member' using errcode = 'P0001';
  end if;

  update public.organizer_assignments
     set user_id = p_user_id, source = 'override', status = 'assigned', assigned_by = (select auth.uid()),
         note = null, skipped_by = null, swap_settled = false, kept_turn = false
   where id = v_a.id
  returning * into v_result;

  update public.organizer_offers set status = 'expired', responded_at = now()
   where assignment_id = v_a.id and status = 'offered';

  perform public.enqueue_notifications(
    v_a.club_id, array[p_user_id], 'organizer_assigned',
    case when v_a.ends_on - v_a.starts_on = 6 then 'You''re organizing this week' else 'You''re organizing' end,
    'An administrator assigned you as organizer for ' || public.turn_text(v_a.starts_on, v_a.ends_on) || '.',
    '/rotation', 'organizer_assigned:' || v_a.starts_on || ':' || p_user_id);
  return v_result;
end;
$$;

create or replace function public.request_organizer_replacement(p_week_id uuid, p_note text default null)
returns public.organizer_assignments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_a      public.organizer_assignments;
  v_result public.organizer_assignments;
begin
  v_a := public.resolve_turn(p_week_id);
  update public.organizer_assignments
     set status = 'replacement_requested', note = nullif(btrim(p_note), ''), skipped_by = v_uid,
         swap_settled = false
   where id = v_a.id and user_id = v_uid and status = 'assigned'
     and now() < public.turn_end_at(v_a.club_id, v_a.ends_on)
  returning * into v_result;
  if v_result.id is null then
    raise exception 'You are not the organizer of this week' using errcode = 'P0001';
  end if;

  perform public.offer_next_organizer(v_result.id);
  return v_result;
end;
$$;

create or replace function public.take_over_organizer(p_week_id uuid)
returns public.organizer_assignments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid      uuid := (select auth.uid());
  v_a        public.organizer_assignments;
  v_previous uuid;
  v_result   public.organizer_assignments;
begin
  v_a := public.resolve_turn(p_week_id);
  if v_a.id is null or not exists (
       select 1 from public.club_members
       where club_id = v_a.club_id and user_id = v_uid and status = 'active') then
    raise exception 'Only active members can take over' using errcode = '42501';
  end if;

  select user_id into v_previous from public.organizer_assignments where id = v_a.id for update;
  update public.organizer_assignments
     set user_id = v_uid, source = 'swap', status = 'assigned', assigned_by = v_uid, note = null,
         skipped_by = coalesce(skipped_by, v_previous), swap_settled = false
   where id = v_a.id and status = 'replacement_requested' and user_id <> v_uid
     and now() < public.turn_end_at(v_a.club_id, v_a.ends_on)
  returning * into v_result;
  if v_result.id is null then
    raise exception 'No replacement is needed for this week' using errcode = 'P0001';
  end if;

  update public.organizer_offers
     set status = case when user_id = v_uid then 'accepted' else 'expired' end, responded_at = now()
   where assignment_id = v_a.id and status = 'offered';

  perform public.enqueue_notifications(
    v_a.club_id, array[v_previous], 'organizer_replacement', 'Replacement found',
    coalesce(public.member_short_name(v_uid), 'Someone') || ' took over organizing '
      || public.turn_text(v_a.starts_on, v_a.ends_on) || '. You''ll take their next turn.',
    '/rotation', 'organizer_replaced:' || v_a.starts_on || ':' || v_uid);
  return v_result;
end;
$$;

create or replace function public.offer_next_organizer(p_week_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_a    public.organizer_assignments;
  v_from uuid;
  v_pos  integer;
  v_next uuid;
begin
  v_a := public.resolve_turn(p_week_id);
  select * into v_a from public.organizer_assignments where id = v_a.id for update;
  if v_a.id is null or v_a.status <> 'replacement_requested'
     or now() >= public.turn_end_at(v_a.club_id, v_a.ends_on) then
    return null;
  end if;
  if exists (select 1 from public.organizer_offers where assignment_id = v_a.id and status = 'offered') then
    return null;
  end if;

  v_from := coalesce(v_a.skipped_by, v_a.user_id);
  select r.position into v_pos from public.organizer_rotation r
   where r.club_id = v_a.club_id and r.user_id = v_from;

  select r.user_id into v_next
    from public.organizer_rotation r
    join public.club_members m on m.club_id = r.club_id and m.user_id = r.user_id
   where r.club_id = v_a.club_id and r.eligible and m.status = 'active'
     and r.user_id <> v_a.user_id and r.user_id <> v_from
     and not exists (select 1 from public.organizer_offers o
                      where o.assignment_id = v_a.id and o.user_id = r.user_id)
   order by (r.position <= coalesce(v_pos, 0)), r.position
   limit 1;
  if v_next is null then
    return null;
  end if;

  insert into public.organizer_offers (club_id, week_id, user_id, assignment_id)
  values (v_a.club_id, v_a.week_id, v_next, v_a.id);
  perform public.enqueue_notifications(
    v_a.club_id, array[v_next], 'organizer_replacement',
    case when v_a.ends_on - v_a.starts_on = 6 then 'Can you organize this week?' else 'Can you organize?' end,
    coalesce(public.member_short_name(v_from), 'The organizer') || ' can''t organize '
      || public.turn_text(v_a.starts_on, v_a.ends_on) || '. Will you take over? You''d swap turns.',
    '/', 'organizer_offer:' || v_a.starts_on || ':' || v_next);
  return v_next;
end;
$$;

create or replace function public.respond_organizer_offer(p_week_id uuid, p_accept boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_turn uuid;
begin
  select o.assignment_id into v_turn from public.organizer_offers o
   where o.user_id = v_uid and o.status = 'offered'
     and (o.assignment_id = p_week_id or o.week_id = p_week_id)
   order by o.created_at desc
   limit 1;
  if v_turn is null then
    raise exception 'This question has already been answered' using errcode = 'P0001';
  end if;
  if coalesce(p_accept, false) then
    perform public.take_over_organizer(v_turn);
  else
    update public.organizer_offers set status = 'declined', responded_at = now()
     where assignment_id = v_turn and user_id = v_uid and status = 'offered';
    perform public.offer_next_organizer(v_turn);
  end if;
end;
$$;

-- No meet wasn't the organizer's fault: on every day of the turn they were free, fewer than 3
-- others were. Needs at least one answer from them during the turn.
create or replace function public.organizer_excused(p_week_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select exists (select 1 from public.weekly_availability me
                     join public.weeks w on w.id = me.week_id
                    where w.club_id = a.club_id and me.user_id = a.user_id
                      and w.week_start + me.day - 1 between a.starts_on and a.ends_on)
       and not exists (
         select 1 from public.weekly_availability me
           join public.weeks w on w.id = me.week_id
          where w.club_id = a.club_id and me.user_id = a.user_id
            and w.week_start + me.day - 1 between a.starts_on and a.ends_on
            and me.state in ('available', 'maybe')
            and (select count(*)
                   from public.weekly_availability o
                   join public.club_members m on m.club_id = a.club_id and m.user_id = o.user_id
                                              and m.status = 'active'
                  where o.week_id = me.week_id and o.day = me.day
                    and o.user_id <> a.user_id and o.state = 'available') >= 3)
      from public.resolve_turn(p_week_id) a
     where a.id is not null), false);
$$;

create or replace function public.can_volunteer(p_week_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select now() < public.turn_end_at(a.club_id, a.ends_on) and a.status = 'assigned'
       and a.user_id <> p_user_id
       and exists (select 1 from public.club_members m
                    where m.club_id = a.club_id and m.user_id = p_user_id and m.status = 'active')
       and not exists (select 1 from public.events e join public.clubs c on c.id = e.club_id
                        where e.club_id = a.club_id and e.status = 'scheduled' and e.organizer_id = a.user_id
                          and (e.starts_at at time zone c.timezone)::date between a.starts_on and a.ends_on)
       and not exists (select 1 from public.organizer_volunteers v
                        where v.assignment_id = a.id and v.user_id = p_user_id)
      from public.resolve_turn(p_week_id) a
     where a.id is not null), false);
$$;

create or replace function public.volunteer_state(p_week_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'behind', public.member_falling_behind(a.club_id, (select auth.uid())),
    'can_volunteer', public.can_volunteer(a.id, (select auth.uid())),
    'request', (select v.status from public.organizer_volunteers v
                 where v.assignment_id = a.id and v.user_id = (select auth.uid())))
    from public.resolve_turn(p_week_id) a
   where a.id is not null and coalesce(public.is_club_member(a.club_id), false);
$$;

create or replace function public.volunteer_to_organize(p_week_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_a       public.organizer_assignments;
  v_channel public.chat_channels;
  v_req     public.organizer_volunteers;
  v_msg     uuid;
  v_name    text;
begin
  v_a := public.resolve_turn(p_week_id);
  if v_a.id is null or not public.can_volunteer(v_a.id, v_uid) then
    raise exception 'You can''t volunteer for this week' using errcode = 'P0001';
  end if;

  insert into public.organizer_volunteers (club_id, week_id, user_id, organizer_id, assignment_id)
  values (v_a.club_id, v_a.week_id, v_uid, v_a.user_id, v_a.id)
  returning * into v_req;

  v_name := coalesce(public.member_short_name(v_uid), 'Someone');
  v_channel := public.open_direct_chat(v_a.club_id, v_a.user_id);
  insert into public.chat_messages (channel_id, club_id, sender_id, kind, body, payload)
  values (v_channel.id, v_a.club_id, v_uid, 'system',
          '🙋 ' || v_name || ' would like to organize ' || public.turn_text(v_a.starts_on, v_a.ends_on)
            || ' instead of you.',
          jsonb_build_object('volunteer_request', v_req.id, 'status', 'pending'))
  returning id into v_msg;
  update public.organizer_volunteers set message_id = v_msg where id = v_req.id;

  perform public.enqueue_notifications(
    v_a.club_id, array[v_a.user_id], 'organizer_replacement',
    '🙋 ' || v_name || ' wants to organize'
      || case when v_a.ends_on - v_a.starts_on = 6 then ' this week' else ' your turn' end,
    'Open the chat to approve or decline.', '/chat/' || v_channel.slug,
    'volunteer:' || v_req.id);
  return v_req.id;
end;
$$;

create or replace function public.respond_volunteer_request(p_request_id uuid, p_approve boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_req   public.organizer_volunteers;
  v_a     public.organizer_assignments;
  v_name  text;
  v_other public.organizer_volunteers;
begin
  select * into v_req from public.organizer_volunteers where id = p_request_id for update;
  if v_req.id is null then
    raise exception 'Request not found' using errcode = 'P0001';
  end if;
  select * into v_a from public.organizer_assignments where id = v_req.assignment_id for update;
  if not (v_a.user_id = v_uid or coalesce(public.is_club_admin(v_req.club_id), false)) then
    raise exception 'Only this week''s organizer can answer' using errcode = '42501';
  end if;
  if v_req.status <> 'pending' then
    raise exception 'This request has already been answered' using errcode = 'P0001';
  end if;
  v_name := coalesce(public.member_short_name(v_a.user_id), 'The organizer');

  if coalesce(p_approve, false) then
    if now() >= public.turn_end_at(v_a.club_id, v_a.ends_on) or v_a.status <> 'assigned' then
      raise exception 'This week can''t be handed over any more' using errcode = 'P0001';
    end if;
    -- Volunteering is an extra turn: nobody owes anybody a swap.
    update public.organizer_assignments
       set user_id = v_req.user_id, source = 'swap', status = 'assigned', note = 'Volunteered',
           assigned_by = v_uid, skipped_by = null, swap_settled = false, kept_turn = false
     where id = v_a.id;
    update public.organizer_volunteers set status = 'approved', responded_at = now()
     where id = v_req.id returning * into v_req;
    for v_other in
      update public.organizer_volunteers set status = 'expired', responded_at = now()
       where assignment_id = v_req.assignment_id and status = 'pending' returning *
    loop
      perform public.volunteer_message_status(v_other);
    end loop;
    perform public.enqueue_notifications(
      v_req.club_id, array[v_req.user_id], 'organizer_assigned',
      case when v_a.ends_on - v_a.starts_on = 6 then 'You''re organizing this week!' else 'You''re organizing!' end,
      v_name || ' said yes. '
        || case when v_a.unit = 'day' then 'Plan something: +10 if at least 2 others check in.'
                else 'Plan the meet: 2 others need to check in for +20.' end,
      '/events/new', 'volunteer_ok:' || v_req.id);
  else
    update public.organizer_volunteers set status = 'declined', responded_at = now()
     where id = v_req.id returning * into v_req;
    perform public.enqueue_notifications(
      v_req.club_id, array[v_req.user_id], 'organizer_replacement',
      v_name || case when v_a.ends_on - v_a.starts_on = 6 then ' is organizing this week' else ' is organizing' end,
      'Thanks for offering! Maybe next time.', '/rotation', 'volunteer_no:' || v_req.id);
  end if;
  perform public.volunteer_message_status(v_req);
end;
$$;

-- 5. Events: the organizer creates events during their turn ---------------------------------------

create or replace function public.can_create_event(p_club_id uuid, p_category public.event_category,
                                                   p_starts_at timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_club_admin(p_club_id)
      or (exists (
            select 1 from public.club_members m
            where m.club_id = p_club_id and m.user_id = (select auth.uid()) and m.status = 'active')
          and exists (
            select 1
            from public.organizer_assignments a
            join public.clubs c on c.id = a.club_id
            where a.club_id = p_club_id
              and a.user_id = (select auth.uid())
              and (p_starts_at at time zone c.timezone)::date between a.starts_on and a.ends_on));
$$;

-- 6. Scheduled jobs, Home and scores --------------------------------------------------------

CREATE OR REPLACE FUNCTION public.run_club_jobs(p_club_id uuid, p_now timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    -- Only people who haven't already filled in this week (early answers count).
    perform public.enqueue_notifications(
      p_club_id,
      array(select u from unnest(public.active_member_ids(p_club_id)) as u
             where not exists (select 1 from public.weekly_availability a
                                where a.week_id = v_week.id and a.user_id = u)),
      'availability_open',
      'When are you free this week?',
      'Weekly availability is open. Deadline: ' || to_char(v_week.deadline_at at time zone v_tz, 'Dy HH24:MI') || '.',
      '/availability', 'availability_open:' || v_ws);
    v_done := array_append(v_done, 'week_open');
  end if;

  -- 1b. The organizer turn running today (created if needed), announced once.
  if p_now >= v_week.opens_at then
    v_asg := public.ensure_turn(p_club_id, (p_now at time zone v_tz)::date);
    if v_asg.id is not null and public.claim_job(p_club_id, 'turn_open', v_asg.id::text) then
      perform public.enqueue_notifications(
        p_club_id, array[v_asg.user_id], 'organizer_assigned',
        case when v_asg.ends_on - v_asg.starts_on = 6 then 'You''re organizing this week'
             else 'You''re organizing: ' || public.turn_text(v_asg.starts_on, v_asg.ends_on) end,
        case when v_asg.ends_on - v_asg.starts_on = 6
               then 'You''re this week''s organizer. Check availability on Wednesday and plan the meet.'
             when v_asg.unit = 'day'
               then 'Your turn as organizer. A meet is optional: +10 if at least 2 others come.'
             else 'Your turn as organizer. Plan one meet during it.' end,
        '/rotation', 'organizer_assigned:' || v_asg.starts_on || ':' || v_asg.user_id);
    end if;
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
    v_asg := public.current_turn(p_club_id, (p_now at time zone v_tz)::date);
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
$function$;

CREATE OR REPLACE FUNCTION public.run_event_jobs(p_club_id uuid, p_now timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    v_asg := public.current_turn(p_club_id, (p_now at time zone v_tz)::date);
    if v_asg.id is not null and v_asg.unit = 'week'
       and not exists (select 1 from public.events e
                       where e.club_id = p_club_id and e.status = 'scheduled'
                         and (e.starts_at at time zone v_tz)::date between v_asg.starts_on and v_asg.ends_on)
       and public.claim_job(p_club_id, 'organizer_event_nudge', v_ws::text) then
      perform public.enqueue_notifications(
        p_club_id, array[v_asg.user_id], 'organizer_summary', 'No meet planned yet',
        case when v_asg.ends_on - v_asg.starts_on = 6
               then 'Pick a day from the availability summary and create this week''s meet.'
             else 'Pick a day from the availability summary and create your meet.' end,
        '/events/new', 'organizer_event_nudge:' || v_ws);
      v_done := array_append(v_done, 'organizer_event_nudge');
    end if;
  end if;

  return to_jsonb(v_done);
end;
$function$;

CREATE OR REPLACE FUNCTION public.settle_event_attendance(p_event_id uuid, p_now timestamp with time zone)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_event public.events;
  v_since date;
  v_user  uuid;
  v_tz    text;
  v_pts   integer;
begin
  select * into v_event from public.events where id = p_event_id for update;
  if not found or v_event.attendance_settled_at is not null then return; end if;
  select s.scores_since into v_since from public.club_settings s where s.club_id = v_event.club_id;
  select c.timezone into v_tz from public.clubs c where c.id = v_event.club_id;
  -- Events during a day turn are worth 5.
  v_pts := case when coalesce(
             (select a.unit from public.organizer_assignments a
               where a.club_id = v_event.club_id
                 and (v_event.starts_at at time zone v_tz)::date between a.starts_on and a.ends_on
               order by a.starts_on desc limit 1),
             (select s.turn_unit from public.club_settings s where s.club_id = v_event.club_id)) = 'day'
           then 5 end;

  if v_event.status = 'scheduled'
     and (v_event.starts_at at time zone (select c.timezone from public.clubs c where c.id = v_event.club_id))::date >= coalesce(v_since, current_date) then
    for v_user in
      insert into public.points_ledger (club_id, user_id, kind, delta, event_id, source, reason, points)
      select v_event.club_id, c.user_id, 'attended', 1, v_event.id, 'auto', v_event.title, v_pts
        from public.event_checkins c
        join public.club_members m on m.club_id = v_event.club_id and m.user_id = c.user_id
       where c.event_id = v_event.id
      on conflict do nothing
      returning user_id
    loop
      perform public.enqueue_notifications(
        v_event.club_id, array[v_user], 'points', '+' || coalesce(v_pts, 10) || ' for ' || v_event.title,
        coalesce(public.member_rank_text(v_event.club_id, v_user), ''),
        '/leaderboard', 'points_attended:' || v_event.id || ':' || v_user);
    end loop;
  end if;
  update public.events set attendance_settled_at = p_now where id = v_event.id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.run_score_jobs(p_club_id uuid, p_now timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_tz      text := (select c.timezone from public.clubs c where c.id = p_club_id);
  v_since   date;
  v_event   public.events;
  v_row     record;
  v_due     timestamptz;
  v_asked   int := 0;
  v_events  int := 0;
  v_weeks   int := 0;
  v_excused int := 0;
  v_meet    public.events;
  v_week    text;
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

  -- Turns that ended at least 3 days ago. Week turns: organized (+20), failed (−20) or excused.
  -- Day turns: +10 when there was a meet, otherwise nothing.
  for v_row in
    select a.* from public.organizer_assignments a
     where a.club_id = p_club_id and a.starts_on >= v_since
       and p_now >= public.turn_end_at(p_club_id, a.ends_on) + interval '3 days'
       and not exists (select 1 from public.scheduled_job_runs j
                        where j.club_id = p_club_id and j.job_key = 'turn_score'
                          and j.period_key = a.id::text)
  loop
    if not public.claim_job(p_club_id, 'turn_score', v_row.id::text) then continue; end if;
    v_meet := null;
    select e.* into v_meet from public.events e
     where e.club_id = p_club_id and e.status = 'scheduled'
       and e.organizer_id = v_row.user_id and e.starts_at <= p_now
       and (e.starts_at at time zone v_tz)::date between v_row.starts_on and v_row.ends_on
       and (select count(*) from public.event_checkins c
             where c.event_id = e.id and c.user_id <> v_row.user_id) >= 2
     order by e.starts_at
     limit 1;
    v_week := public.turn_text(v_row.starts_on, v_row.ends_on);
    if v_row.unit = 'day' then
      if v_meet.id is null then
        v_excused := v_excused + 1;
        continue;
      end if;
      insert into public.points_ledger (club_id, user_id, kind, delta, week_id, assignment_id, points, source, reason)
      values (p_club_id, v_row.user_id, 'organized', 1, v_row.week_id, v_row.id, 10, 'auto', 'Turn ' || v_week)
      on conflict do nothing;
      insert into public.club_activity (club_id, actor_id, kind, week_id, detail, score)
      values (p_club_id, v_row.user_id, 'organized', v_row.week_id, left(v_meet.title, 120), 10);
      perform public.enqueue_notifications(
        p_club_id, array[v_row.user_id], 'points', '+10 for organizing ' || v_meet.title,
        coalesce(public.member_rank_text(p_club_id, v_row.user_id), ''),
        '/leaderboard', 'points_turn:' || v_row.id);
      v_weeks := v_weeks + 1;
      continue;
    end if;
    if v_meet.id is null and (v_row.status = 'replacement_requested' or public.organizer_excused(v_row.id)) then
      v_excused := v_excused + 1;
      continue;
    end if;
    insert into public.points_ledger (club_id, user_id, kind, delta, week_id, assignment_id, source, reason)
    values (p_club_id, v_row.user_id, case when v_meet.id is not null then 'organized' else 'failed' end, 1,
            v_row.week_id, v_row.id, 'auto',
            case when v_row.ends_on - v_row.starts_on = 6 then 'Week of ' || to_char(v_row.starts_on, 'DD Mon')
                 else 'Turn ' || v_week end)
    on conflict do nothing;
    if v_meet.id is not null then
      insert into public.club_activity (club_id, actor_id, kind, week_id, detail)
      values (p_club_id, v_row.user_id, 'organized', v_row.week_id, left(v_meet.title, 120));
      perform public.enqueue_notifications(
        p_club_id, array[v_row.user_id], 'points', '+20 for organizing ' || v_meet.title,
        coalesce(public.member_rank_text(p_club_id, v_row.user_id), ''),
        '/leaderboard', 'points_week:' || v_row.week_id);
    else
      perform public.enqueue_notifications(
        p_club_id, array[v_row.user_id], 'points', '−20: no meet in ' || v_week,
        'At least 2 others need to check in at your meet. '
          || coalesce(public.member_rank_text(p_club_id, v_row.user_id), ''),
        '/leaderboard', 'points_week:' || v_row.week_id);
    end if;
    v_weeks := v_weeks + 1;
  end loop;

  return jsonb_build_object('asked', v_asked, 'settled_events', v_events, 'settled_weeks', v_weeks,
                            'excused_weeks', v_excused);
end;
$function$;

CREATE OR REPLACE FUNCTION public.run_volunteer_jobs(p_club_id uuid, p_now timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_tz     text := (select c.timezone from public.clubs c where c.id = p_club_id);
  v_week   public.weeks;
  v_users  uuid[];
  v_req    public.organizer_volunteers;
  v_nudged int := 0;
  v_expired int := 0;
begin
  select w.* into v_week from public.weeks w
   where w.club_id = p_club_id and w.week_start = public.club_week_start(p_club_id, p_now);
  if v_week.id is not null
     and (p_now at time zone v_tz)::time >= time '10:00'
     and (p_now at time zone v_tz)::date = v_week.week_start
     and public.claim_job(p_club_id, 'behind_nudge', v_week.week_start::text) then
    select array_agg(m.user_id) into v_users
      from public.club_members m
     where m.club_id = p_club_id and m.status = 'active'
       and public.member_falling_behind(p_club_id, m.user_id)
       and public.can_volunteer(v_week.id, m.user_id);
    if coalesce(cardinality(v_users), 0) > 0 then
      perform public.enqueue_notifications(
        p_club_id, v_users, 'points', 'You''re falling behind on points',
        case when (public.current_turn(p_club_id, (p_now at time zone v_tz)::date)).unit = 'day'
               then 'Volunteer to organize and catch up: +10.'
             else 'Volunteer to organize this week''s meet and catch up: +20.' end, '/',
        'behind:' || v_week.week_start);
      v_nudged := cardinality(v_users);
    end if;
  end if;

  for v_req in
    update public.organizer_volunteers v set status = 'expired', responded_at = p_now
      from public.organizer_assignments a
     where a.id = v.assignment_id and v.club_id = p_club_id and v.status = 'pending'
       and (p_now >= public.turn_end_at(a.club_id, a.ends_on) or p_now >= v.created_at + interval '24 hours')
    returning v.*
  loop
    perform public.volunteer_message_status(v_req);
    v_expired := v_expired + 1;
  end loop;
  return jsonb_build_object('nudged', v_nudged, 'expired', v_expired);
end;
$function$;

CREATE OR REPLACE FUNCTION public.run_organizer_offer_jobs(p_club_id uuid, p_now timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_offer  record;
  v_passed int := 0;
  v_closed int := 0;
begin
  for v_offer in
    select o.id, o.assignment_id, public.turn_end_at(a.club_id, a.ends_on) as closes_at, o.created_at
      from public.organizer_offers o
      join public.organizer_assignments a on a.id = o.assignment_id
     where o.club_id = p_club_id and o.status = 'offered'
       and (p_now >= public.turn_end_at(a.club_id, a.ends_on) or p_now >= o.created_at + interval '24 hours')
  loop
    update public.organizer_offers set status = 'expired', responded_at = p_now where id = v_offer.id;
    if p_now >= v_offer.closes_at then
      v_closed := v_closed + 1;
    else
      perform public.offer_next_organizer(v_offer.assignment_id);
      v_passed := v_passed + 1;
    end if;
  end loop;
  return jsonb_build_object('passed_on', v_passed, 'closed', v_closed);
end;
$function$;

CREATE OR REPLACE FUNCTION public.home_week(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_week  public.weeks;
  v_uid   uuid := auth.uid();
  v_today date := (now() at time zone 'Europe/Vilnius')::date;
begin
  v_week := public.ensure_current_week(p_club_id);

  return jsonb_build_object(
    'week', to_jsonb(v_week),
    'summary', public.week_summary(v_week.id),
    'organizer', (
      select to_jsonb(a) || jsonb_build_object(
        'week', jsonb_build_object('week_start', v_week.week_start, 'closes_at', v_week.closes_at),
        'profile', (
          select jsonb_build_object(
            'first_name', p.first_name, 'last_name', p.last_name, 'nickname', p.nickname,
            'email', p.email, 'avatar_path', p.avatar_path, 'avatar_url', p.avatar_url)
          from public.profiles p where p.id = a.user_id))
      from public.organizer_assignments a
      where a.club_id = p_club_id and a.starts_on <= v_today and a.ends_on >= v_today
      order by a.starts_on desc
      limit 1),
    'next_organizer', (select to_jsonb(p) from public.preview_rotation(p_club_id, 1) p limit 1),
    'submitted', exists (
      select 1 from public.weekly_availability r
      where r.week_id = v_week.id and r.user_id = v_uid),
    'can_repeat', (
      select count(*) = 7 from public.weekly_availability r
        join public.weeks w on w.id = r.week_id
       where w.club_id = p_club_id and w.week_start = v_week.week_start - 7
         and r.user_id = v_uid),
    -- An event during today's turn (or this week, without a turn).
    'has_week_event', exists (
      select 1 from public.events e
        left join lateral (
          select t.starts_on, t.ends_on from public.organizer_assignments t
           where t.club_id = p_club_id and t.starts_on <= v_today and t.ends_on >= v_today
           order by t.starts_on desc limit 1) t on true
      where e.club_id = p_club_id and e.status = 'scheduled'
        and case when t.starts_on is null then e.week_start = v_week.week_start
                 else (e.starts_at at time zone 'Europe/Vilnius')::date between t.starts_on and t.ends_on end),
    'moods', coalesce((
      select jsonb_agg(to_jsonb(m)) from public.weekly_moods m where m.week_id = v_week.id),
      '[]'::jsonb),
    -- Upcoming events (next 14 days) I haven't answered yet.
    'rsvp_pending', coalesce((
      select jsonb_agg(jsonb_build_object('id', e.id, 'title', e.title, 'starts_at', e.starts_at)
                       order by e.starts_at)
        from (select * from public.events e
               where e.club_id = p_club_id and e.status = 'scheduled'
                 and e.starts_at > now() and e.starts_at < now() + interval '14 days'
                 and not exists (select 1 from public.event_attendance x
                                  where x.event_id = e.id and x.user_id = v_uid)
               order by e.starts_at limit 5) e),
      '[]'::jsonb),
    -- Open polls (in chats I can see) I haven't voted in.
    'polls_pending', coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'question', p.question,
                                          'channel_id', p.channel_id, 'slug', c.slug,
                                          'kind', c.kind, 'event_id', p.event_id)
                       order by p.created_at desc)
        from (select * from public.polls p
               where p.club_id = p_club_id and p.resolved_at is null
                 and (p.closes_at is null or p.closes_at > now())
                 and not exists (select 1 from public.poll_votes v
                                  where v.poll_id = p.id and v.user_id = v_uid)
               order by p.created_at desc limit 5) p
        left join public.chat_channels c on c.id = p.channel_id),
      '[]'::jsonb),
    -- Birthdays today and in the next 7 days (29 February counts on 28 February).
    'birthdays', coalesce((
      select jsonb_agg(jsonb_build_object('user_id', b.id, 'days', b.days) order by b.days)
        from (select p.id,
                     (case when nb >= v_today then nb else (p.birthday + make_interval(
                        years => extract(year from v_today)::int + 1
                                 - extract(year from p.birthday)::int))::date end) - v_today as days
                from public.profiles p
                join public.club_members m on m.user_id = p.id
                cross join lateral (select (p.birthday + make_interval(
                        years => extract(year from v_today)::int
                                 - extract(year from p.birthday)::int))::date as nb) n
               where m.club_id = p_club_id and m.status in ('active', 'paused')
                 and p.birthday is not null) b
       where b.days between 0 and 7),
      '[]'::jsonb)
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.club_scores(p_club_id uuid)
 RETURNS TABLE(user_id uuid, attended integer, organized integer, failed integer, points integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with sums as (
    select m.user_id,
           greatest(0, coalesce(sum(l.delta) filter (where l.kind = 'attended'), 0))::int  as attended,
           greatest(0, coalesce(sum(l.delta) filter (where l.kind = 'organized'), 0))::int as organized,
           greatest(0, coalesce(sum(l.delta) filter (where l.kind = 'failed'), 0))::int    as failed,
           coalesce(sum(l.delta * coalesce(l.points, case l.kind when 'attended' then 10 else 20 end) * case l.kind when 'failed' then -1 else 1 end), 0) as pts
      from public.club_members m
      left join public.points_ledger l on l.club_id = m.club_id and l.user_id = m.user_id
     where m.club_id = p_club_id and coalesce(public.is_club_member(p_club_id), false)
     group by m.user_id
  )
  select s.user_id, s.attended, s.organized, s.failed,
         greatest(0, s.pts)::int
    from sums s;
$function$;

CREATE OR REPLACE FUNCTION public.club_scores_internal(p_club_id uuid)
 RETURNS TABLE(user_id uuid, points integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select m.user_id,
         greatest(0, coalesce(sum(l.delta * coalesce(l.points, case l.kind when 'attended' then 10 else 20 end) * case l.kind when 'failed' then -1 else 1 end), 0))::int
    from public.club_members m
    left join public.points_ledger l on l.club_id = m.club_id and l.user_id = m.user_id
   where m.club_id = p_club_id and m.status in ('active', 'paused')
   group by m.user_id;
$function$;

CREATE OR REPLACE FUNCTION public.club_leaderboard(p_club_id uuid, p_period text DEFAULT 'all'::text)
 RETURNS TABLE(user_id uuid, attended integer, organized integer, failed integer, points integer, rank integer, attend_streak integer, organize_streak integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with club as (
    select c.timezone as tz,
           case p_period
             when 'week' then public.club_week_start(c.id, now())
             when 'month' then date_trunc('month', now() at time zone c.timezone)::date
           end as since
      from public.clubs c
     where c.id = p_club_id and coalesce(public.is_club_member(p_club_id), false)
  ),
  members as (
    select m.user_id from public.club_members m, club
     where m.club_id = p_club_id and m.status in ('active', 'paused')
  ),
  -- Each change counts on the day it's about: the event, the week, or (admin) when it was made.
  ledger as (
    select l.user_id, l.kind, l.delta, l.points
      from public.points_ledger l
      cross join club
      left join public.events e on e.id = l.event_id
      left join public.weeks w on w.id = l.week_id
     where l.club_id = p_club_id
       and (club.since is null
            or coalesce((e.starts_at at time zone club.tz)::date, w.week_start,
                        (l.created_at at time zone club.tz)::date) >= club.since)
  ),
  sums as (
    select m.user_id,
           greatest(0, coalesce(sum(l.delta) filter (where l.kind = 'attended'), 0))::int  as attended,
           greatest(0, coalesce(sum(l.delta) filter (where l.kind = 'organized'), 0))::int as organized,
           greatest(0, coalesce(sum(l.delta) filter (where l.kind = 'failed'), 0))::int    as failed,
           coalesce(sum(l.delta * coalesce(l.points, case l.kind when 'attended' then 10 else 20 end) * case l.kind when 'failed' then -1 else 1 end), 0) as pts
      from members m
      left join ledger l on l.user_id = m.user_id
     group by m.user_id
  ),
  -- Settled events, newest first, for attendance streaks.
  settled as (
    select e.id, e.starts_at from public.events e
     where e.club_id = p_club_id and e.status = 'scheduled' and e.attendance_settled_at is not null
  ),
  went as (
    select distinct l.event_id, l.user_id from public.points_ledger l
     where l.club_id = p_club_id and l.kind = 'attended' and l.event_id is not null
  ),
  streaks as (
    select m.user_id,
           (select count(*) from settled s
             where s.starts_at > coalesce(
               (select max(s2.starts_at) from settled s2
                 where not exists (select 1 from went g where g.event_id = s2.id and g.user_id = m.user_id)),
               '-infinity'::timestamptz))::int as attend_streak,
           (select count(*) from public.points_ledger o
              join public.weeks ow on ow.id = o.week_id
             where o.club_id = p_club_id and o.user_id = m.user_id and o.source = 'auto'
               and o.kind = 'organized'
               and ow.week_start > coalesce(
                 (select max(fw.week_start) from public.points_ledger f
                    join public.weeks fw on fw.id = f.week_id
                   where f.club_id = p_club_id and f.user_id = m.user_id and f.source = 'auto'
                     and f.kind = 'failed'),
                 '-infinity'::date))::int as organize_streak
      from members m
  )
  select s.user_id, s.attended, s.organized, s.failed, p.points,
         (rank() over (order by p.points desc))::int,
         st.attend_streak, st.organize_streak
    from sums s
    cross join lateral (select greatest(0, s.pts)::int as points) p
    join streaks st on st.user_id = s.user_id
   order by p.points desc, s.user_id;
$function$;

-- 7. Privileges ------------------------------------------------------------------------------------

revoke execute on function public.organizer_turn_defaults() from public, anon, authenticated;
revoke execute on function public.turn_end_date(text, integer, date) from public, anon, authenticated;
revoke execute on function public.turn_end_at(uuid, date) from public, anon, authenticated;
revoke execute on function public.turn_text(date, date) from public, anon, authenticated;
revoke execute on function public.current_turn(uuid, date) from public, anon, authenticated;
revoke execute on function public.resolve_turn(uuid) from public, anon, authenticated;
revoke execute on function public.create_turn(uuid, date) from public, anon, authenticated;
revoke execute on function public.ensure_turn(uuid, date) from public, anon, authenticated;
revoke execute on function public.set_turn_length(uuid, text, integer) from public, anon;
grant execute on function public.set_turn_length(uuid, text, integer) to authenticated;
revoke execute on function public.preview_rotation(uuid, integer) from public, anon;
grant execute on function public.preview_rotation(uuid, integer) to authenticated;
