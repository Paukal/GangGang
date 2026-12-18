-- =============================================================================
-- GangGang — Google sign-in + member-sent invitation links.
--
-- Sign-ups are open at the Auth level (Google needs that), but an account has
-- no access to anything until it joins a club by redeeming an invitation link.
-- Any active member can create invitations; links are single-use and expire.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Profiles: names and photo from Google.
-- ---------------------------------------------------------------------------
alter table public.profiles
  add column avatar_url text check (avatar_url is null or (avatar_url like 'https://%' and char_length(avatar_url) <= 1000));

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_meta  jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  v_full  text := btrim(coalesce(v_meta ->> 'full_name', v_meta ->> 'name', ''));
  v_first text := coalesce(nullif(v_meta ->> 'first_name', ''), nullif(v_meta ->> 'given_name', ''),
                           split_part(v_full, ' ', 1));
  v_last  text := coalesce(nullif(v_meta ->> 'last_name', ''), nullif(v_meta ->> 'family_name', ''),
                           nullif(btrim(substr(v_full, char_length(split_part(v_full, ' ', 1)) + 1)), ''), '');
  v_photo text := coalesce(v_meta ->> 'avatar_url', v_meta ->> 'picture');
begin
  insert into public.profiles (id, email, first_name, last_name, avatar_url)
  values (
    new.id,
    coalesce(new.email, ''),
    left(coalesce(v_first, ''), 60),
    left(v_last, 60),
    case when v_photo like 'https://%' and char_length(v_photo) <= 1000 then v_photo end
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- invitations
-- ---------------------------------------------------------------------------
create table public.invitations (
  id            uuid primary key default gen_random_uuid(),
  club_id       uuid not null references public.clubs (id) on delete cascade,
  -- 192-bit random secret used in the link /invite/<token>.
  token         text not null unique default encode(extensions.gen_random_bytes(24), 'hex'),
  invited_name  text check (invited_name is null or char_length(invited_name) <= 120),
  email         text check (email is null or (char_length(email) <= 254 and email like '%_@_%')),
  invited_by    uuid references public.profiles (id) on delete set null,
  expires_at    timestamptz not null default now() + interval '14 days',
  accepted_by   uuid references public.profiles (id) on delete set null,
  accepted_at   timestamptz,
  revoked_at    timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index invitations_club_idx on public.invitations (club_id, created_at desc);
create index invitations_invited_by_idx on public.invitations (invited_by);
create trigger invitations_updated_at before update on public.invitations
  for each row execute function public.set_updated_at();

-- Any active member may invite (max 20 open invitations each, to limit abuse).
create function public.create_invitation(p_club_id uuid, p_name text default null, p_email text default null)
returns public.invitations
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_result public.invitations;
begin
  if not exists (select 1 from public.club_members
                 where club_id = p_club_id and user_id = v_uid and status = 'active') then
    raise exception 'Only active members can invite' using errcode = '42501';
  end if;
  if (select count(*) from public.invitations
      where invited_by = v_uid and accepted_at is null and revoked_at is null and expires_at > now()) >= 20 then
    raise exception 'You have too many open invitations. Revoke some first.' using errcode = 'P0001';
  end if;

  insert into public.invitations (club_id, invited_name, email, invited_by)
  values (p_club_id, nullif(btrim(p_name), ''), nullif(lower(btrim(p_email)), ''), v_uid)
  returning * into v_result;
  return v_result;
end;
$$;

-- Inviter or admin can revoke an unused invitation.
create function public.revoke_invitation(p_invitation_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.invitations i
     set revoked_at = now()
   where i.id = p_invitation_id
     and i.accepted_at is null and i.revoked_at is null
     and (i.invited_by = (select auth.uid()) or public.is_club_admin(i.club_id));
  if not found then
    raise exception 'Invitation not found or already used' using errcode = 'P0001';
  end if;
end;
$$;

-- Public (also anonymous): what the invite page shows before signing in.
-- Reveals only club name, inviter's first name and the link status.
create function public.get_invitation(p_token text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select jsonb_build_object(
        'club_name', c.name,
        'inviter_first_name', p.first_name,
        'invited_name', i.invited_name,
        'status', case
          when i.revoked_at is not null then 'revoked'
          when i.accepted_at is not null then 'used'
          when i.expires_at <= now() then 'expired'
          else 'valid' end,
        'expires_at', i.expires_at)
     from public.invitations i
     join public.clubs c on c.id = i.club_id
     left join public.profiles p on p.id = i.invited_by
     where i.token = p_token),
    jsonb_build_object('status', 'not_found'));
$$;

-- Redeems an invitation for the signed-in user. Single use. Existing members
-- don't consume the link. Former members are re-activated.
create function public.accept_invitation_token(p_token text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_inv    public.invitations;
  v_status public.member_status;
begin
  if v_uid is null then
    raise exception 'Sign in first' using errcode = '42501';
  end if;

  select * into v_inv from public.invitations where token = p_token for update;
  if v_inv.id is null then
    raise exception 'This invitation link is not valid' using errcode = 'P0002';
  end if;

  select status into v_status from public.club_members where club_id = v_inv.club_id and user_id = v_uid;
  if v_status in ('active', 'paused') then
    return v_inv.club_id; -- already a member; leave the link unused
  end if;

  if v_inv.revoked_at is not null or v_inv.accepted_at is not null or v_inv.expires_at <= now() then
    raise exception 'This invitation has expired or was already used. Ask for a new link.' using errcode = 'P0001';
  end if;

  insert into public.club_members (club_id, user_id, role, status, invited_by)
  values (v_inv.club_id, v_uid, 'member', 'active', v_inv.invited_by)
  on conflict (club_id, user_id) do update set status = 'active', invited_by = excluded.invited_by;

  update public.invitations set accepted_by = v_uid, accepted_at = now() where id = v_inv.id;
  return v_inv.club_id;
end;
$$;

-- The email-invite flow is gone; invitations replace it.
drop function public.accept_invitation();

-- ---------------------------------------------------------------------------
-- Grants & RLS
-- ---------------------------------------------------------------------------
revoke all on public.invitations from anon, authenticated;
grant select on public.invitations to authenticated;
alter table public.invitations enable row level security;

create policy "inviter and admins read invitations" on public.invitations
  for select to authenticated
  using (invited_by = (select auth.uid()) or public.is_club_admin(club_id));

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
  public.accept_invitation_token(text)
to authenticated;
