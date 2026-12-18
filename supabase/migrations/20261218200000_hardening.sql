-- Phase 5 hardening (security review findings).
--  1. A club always keeps at least one active admin.
--  2. Profile photos must live in the member's own storage folder.
--  3. The weekly schedule setting is validated, so a bad value can't break the scheduler.
--  4. Indexes for the unread count and per-member lookups.

-- -----------------------------------------------------------------------------
-- 1. Last active admin
-- -----------------------------------------------------------------------------
create function public.keep_an_admin()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.role = 'admin' and old.status = 'active'
     and (new.role is distinct from 'admin' or new.status is distinct from 'active')
     and not exists (
       select 1 from public.club_members m
        where m.club_id = old.club_id and m.role = 'admin' and m.status = 'active')
  then
    raise exception 'The club needs at least one active admin. Make someone else an admin first.'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- AFTER, so the check sees the table as the statement left it.
create trigger club_members_keep_an_admin after update of role, status on public.club_members
  for each row execute function public.keep_an_admin();

-- -----------------------------------------------------------------------------
-- 2. Avatar path inside the member's own folder (<user id>/...), matching the
--    storage policy that only lets members upload there. NOT VALID: existing
--    rows aren't rechecked, every new value is.
-- -----------------------------------------------------------------------------
alter table public.profiles
  add constraint profiles_avatar_own_folder
  check (avatar_path is null or avatar_path like id::text || '/%') not valid;

-- -----------------------------------------------------------------------------
-- 3. Schedule shape: {"dow": 1-7, "time": "HH:MM"} slots.
-- -----------------------------------------------------------------------------
create function public.valid_schedule_slot(p jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    jsonb_typeof(p) = 'object'
    and jsonb_typeof(p -> 'dow') = 'number'
    and (p ->> 'dow') ~ '^[1-7]$'
    and jsonb_typeof(p -> 'time') = 'string'
    and (p ->> 'time') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$',
    false);
$$;

create function public.schedule_minute(p jsonb)
returns int
language sql
immutable
set search_path = ''
as $$
  select ((p ->> 'dow')::int - 1) * 1440
       + split_part(p ->> 'time', ':', 1)::int * 60
       + split_part(p ->> 'time', ':', 2)::int;
$$;

create function public.valid_schedule(p jsonb)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_slot jsonb;
begin
  if jsonb_typeof(p) is distinct from 'object' then return false; end if;
  if not (public.valid_schedule_slot(p -> 'availability_open')
          and public.valid_schedule_slot(p -> 'availability_deadline')
          and public.valid_schedule_slot(p -> 'organizer_summary')) then
    return false;
  end if;
  -- The deadline must come after availability opens, within the same week.
  if public.schedule_minute(p -> 'availability_deadline') <= public.schedule_minute(p -> 'availability_open') then
    return false;
  end if;
  if p ? 'availability_reminders' then
    if jsonb_typeof(p -> 'availability_reminders') is distinct from 'array'
       or jsonb_array_length(p -> 'availability_reminders') > 10 then
      return false;
    end if;
    for v_slot in select * from jsonb_array_elements(p -> 'availability_reminders') loop
      if not public.valid_schedule_slot(v_slot) then return false; end if;
    end loop;
  end if;
  return true;
end;
$$;

-- A trigger rather than a CHECK constraint: a CHECK runs with the editing user's
-- privileges and would need EXECUTE on valid_schedule; this keeps it private.
create function public.check_schedule()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.valid_schedule(new.schedule) then
    raise exception 'Invalid schedule: each slot needs "dow" 1-7 and "time" HH:MM, and the deadline must come after opening.'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger club_settings_check_schedule before insert or update of schedule on public.club_settings
  for each row execute function public.check_schedule();

-- -----------------------------------------------------------------------------
-- 4. Indexes
-- -----------------------------------------------------------------------------
-- Unread badge: counted on every app start and after every change.
create index notifications_user_unread_idx on public.notifications (user_id) where read_at is null;
-- Per-member lookups (history, "my events") and cascades when a profile is deleted.
create index weekly_availability_user_idx on public.weekly_availability (user_id);
create index weekly_moods_user_idx on public.weekly_moods (user_id);
create index events_organizer_idx on public.events (organizer_id);
create index events_host_idx on public.events (host_id) where host_id is not null;
create index organizer_assignments_user_idx on public.organizer_assignments (user_id);

-- -----------------------------------------------------------------------------
-- Function privileges (PUBLIC gets EXECUTE by default; see core migration).
-- None of the new functions is client-callable; existing grants are unchanged.
-- -----------------------------------------------------------------------------
revoke execute on function
  public.keep_an_admin(),
  public.check_schedule(),
  public.valid_schedule_slot(jsonb),
  public.schedule_minute(jsonb),
  public.valid_schedule(jsonb)
from public, anon, authenticated;
