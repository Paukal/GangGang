-- Event ownership only confers write access while the caller remains a member.
-- Keep paused organizers and hosts eligible, as with other event access.
create or replace function public.can_manage_event(p_event public.events)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_role public.member_role;
  v_status public.member_status;
  v_user uuid := (select auth.uid());
begin
  -- Hold the membership through the caller's mutation. If membership is
  -- changing, wait for the outcome and check the current status.
  select role, status into v_role, v_status
  from public.club_members
  where club_id = p_event.club_id and user_id = v_user
    and status in ('active', 'paused')
  for share;

  return coalesce(found and ((v_role = 'admin' and v_status = 'active')
                  or v_user = p_event.organizer_id or v_user = p_event.host_id), false);
end;
$$;

-- An invitation grants ordinary membership. Reactivation preserves history
-- and cannot reassign an active or paused member's existing role.
create or replace function public.accept_invitation_token(p_token text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_inv public.invitations;
  v_status public.member_status;
begin
  if v_uid is null then
    raise exception 'Sign in first' using errcode = '42501';
  end if;

  select * into v_inv from public.invitations where token = p_token for update;
  if v_inv.id is null then
    raise exception 'This invitation link is not valid' using errcode = 'P0002';
  end if;

  select status into v_status
  from public.club_members where club_id = v_inv.club_id and user_id = v_uid
  for update;
  if v_status in ('active', 'paused') then
    return v_inv.club_id;
  end if;

  if v_inv.revoked_at is not null or v_inv.accepted_at is not null or v_inv.expires_at <= now() then
    raise exception 'This invitation has expired or was already used. Ask for a new link.' using errcode = 'P0001';
  end if;

  insert into public.club_members as membership (club_id, user_id, role, status, invited_by)
  values (v_inv.club_id, v_uid, 'member', 'active', v_inv.invited_by)
  on conflict (club_id, user_id) do update
    set role = 'member', status = 'active', invited_by = excluded.invited_by
    where membership.status in ('former', 'invited');

  if found then
    update public.invitations set accepted_by = v_uid, accepted_at = now() where id = v_inv.id;
  end if;
  return v_inv.club_id;
end;
$$;

-- Serialize changes that remove an active administrator for a club. Updating
-- a dedicated row also makes stale transactions at stronger isolation levels
-- retry instead of each counting an administrator the other is removing.
create schema membership_private;
revoke all on schema membership_private from public, anon, authenticated;
create table membership_private.admin_checks (
  club_id uuid primary key references public.clubs(id) on delete cascade,
  checked_at timestamptz not null
);
revoke all on membership_private.admin_checks from public, anon, authenticated;

drop trigger club_members_keep_admin on public.club_members;
drop function public.ensure_club_keeps_admin();
drop trigger club_members_keep_an_admin on public.club_members;

create or replace function public.keep_an_admin()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.role <> 'admin' or old.status <> 'active' then
    return null;
  end if;
  if tg_op = 'UPDATE' then
    if new.club_id = old.club_id and new.role = 'admin' and new.status = 'active' then
      return null;
    end if;
  end if;

  -- Skip membership rows being deleted by a club deletion.
  if not exists (select 1 from public.clubs where id = old.club_id) then return null; end if;
  insert into membership_private.admin_checks (club_id, checked_at)
  values (old.club_id, clock_timestamp())
  on conflict (club_id) do update set checked_at = excluded.checked_at;

  if not exists (
    select 1 from public.club_members
    where club_id = old.club_id and role = 'admin' and status = 'active'
  ) then
    raise exception 'The club needs at least one active admin. Make someone else an admin first.'
      using errcode = 'P0001';
  end if;
  return null;
end;
$$;

create trigger club_members_keep_an_admin
  after update of club_id, role, status or delete on public.club_members
  for each row execute function public.keep_an_admin();
