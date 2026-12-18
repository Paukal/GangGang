-- =============================================================================
-- GangGang — core schema: clubs, profiles, membership, settings, avatars.
-- Conventions: uuid PKs, timestamptz, snake_case, RLS on every table.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Defence in depth: anon gets nothing in public. Authenticated access is
-- granted per table/column below and always filtered by RLS.
-- ---------------------------------------------------------------------------
revoke all on all tables in schema public from anon;
-- New tables/functions get no automatic Supabase grants to anon/authenticated:
-- every migration must grant explicitly.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke execute on functions from anon, authenticated;
-- NOTE: Postgres also grants EXECUTE to PUBLIC on every new function, and a
-- per-schema ALTER DEFAULT PRIVILEGES cannot remove that. Each migration must
-- therefore end with an explicit function revoke/grant block (see bottom).
-- Test 000_privileges.test.sql enforces this.

-- ---------------------------------------------------------------------------
-- Enums
-- ---------------------------------------------------------------------------
create type public.member_role as enum ('admin', 'member');
create type public.member_status as enum ('invited', 'active', 'paused', 'former');

-- ---------------------------------------------------------------------------
-- updated_at helper
-- ---------------------------------------------------------------------------
create function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- clubs
-- ---------------------------------------------------------------------------
create table public.clubs (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(name) between 1 and 100),
  timezone    text not null default 'Europe/Vilnius',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create trigger clubs_updated_at before update on public.clubs
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- profiles (1:1 with auth.users; created by trigger)
-- ---------------------------------------------------------------------------
create table public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  email        text not null,
  first_name   text not null default '' check (char_length(first_name) <= 60),
  last_name    text not null default '' check (char_length(last_name) <= 60),
  avatar_path  text check (avatar_path is null or char_length(avatar_path) <= 300),
  birthday     date,
  theme        text not null default 'system' check (theme in ('system', 'light', 'dark')),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create unique index profiles_email_lower_key on public.profiles (lower(email));
create trigger profiles_updated_at before update on public.profiles
  for each row execute function public.set_updated_at();

create function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, first_name, last_name)
  values (
    new.id,
    coalesce(new.email, ''),
    left(coalesce(new.raw_user_meta_data ->> 'first_name', ''), 60),
    left(coalesce(new.raw_user_meta_data ->> 'last_name', ''), 60)
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_auth_user();

create function public.handle_auth_user_email_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.profiles set email = coalesce(new.email, '') where id = new.id;
  return new;
end;
$$;

create trigger on_auth_user_email_changed
  after update of email on auth.users
  for each row when (old.email is distinct from new.email)
  execute function public.handle_auth_user_email_change();

-- ---------------------------------------------------------------------------
-- club_members
-- ---------------------------------------------------------------------------
create table public.club_members (
  id                    uuid primary key default gen_random_uuid(),
  club_id               uuid not null references public.clubs (id) on delete cascade,
  user_id               uuid not null references public.profiles (id) on delete cascade,
  role                  public.member_role not null default 'member',
  status                public.member_status not null default 'invited',
  member_since          date not null default (now() at time zone 'Europe/Vilnius')::date,
  mood_visible_default  boolean not null default true,
  invited_by            uuid references public.profiles (id) on delete set null,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (club_id, user_id)
);
create index club_members_user_id_idx on public.club_members (user_id);
create trigger club_members_updated_at before update on public.club_members
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- club_settings (one row per club)
-- Schedule times are LOCAL to clubs.timezone. dow = ISO day (1 = Monday).
-- ---------------------------------------------------------------------------
create table public.club_settings (
  club_id     uuid primary key references public.clubs (id) on delete cascade,
  schedule    jsonb not null default '{
    "availability_open": {"dow": 1, "time": "00:00"},
    "availability_reminders": [{"dow": 1, "time": "18:00"}, {"dow": 2, "time": "12:00"}],
    "availability_deadline": {"dow": 2, "time": "20:00"},
    "organizer_summary": {"dow": 3, "time": "10:00"}
  }'::jsonb,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create trigger club_settings_updated_at before update on public.club_settings
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- RLS helpers. SECURITY DEFINER so policies can consult club_members without
-- recursing into club_members' own policies. search_path pinned.
-- ---------------------------------------------------------------------------
create function public.is_club_member(p_club_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.club_members m
    where m.club_id = p_club_id
      and m.user_id = (select auth.uid())
      and m.status in ('active', 'paused')
  );
$$;

create function public.is_club_admin(p_club_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.club_members m
    where m.club_id = p_club_id
      and m.user_id = (select auth.uid())
      and m.role = 'admin'
      and m.status = 'active'
  );
$$;

-- True when the current user is an active/paused member of any club the
-- given user belongs to (any status, so former members still show in history).
create function public.shares_club_with(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.club_members me
    join public.club_members other on other.club_id = me.club_id
    where me.user_id = (select auth.uid())
      and me.status in ('active', 'paused')
      and other.user_id = p_user_id
  );
$$;

-- Avatar folders are named by user id; compared as text so malformed names never throw.
create function public.can_read_avatar_folder(p_folder text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_folder = (select auth.uid())::text
      or exists (
        select 1
        from public.club_members me
        join public.club_members other on other.club_id = me.club_id
        where me.user_id = (select auth.uid())
          and me.status in ('active', 'paused')
          and other.user_id::text = p_folder
      );
$$;


-- ---------------------------------------------------------------------------
-- Guard: a club must always keep at least one active admin.
-- ---------------------------------------------------------------------------
create function public.ensure_club_keeps_admin()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.role = 'admin' and old.status = 'active'
     and (new.role <> 'admin' or new.status <> 'active')
     and not exists (
       select 1 from public.club_members m
       where m.club_id = old.club_id
         and m.id <> old.id
         and m.role = 'admin'
         and m.status = 'active'
     )
  then
    raise exception 'A club must keep at least one active administrator'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger club_members_keep_admin
  before update of role, status on public.club_members
  for each row execute function public.ensure_club_keeps_admin();

-- ---------------------------------------------------------------------------
-- RPC: called by the client after an invited user sets their password.
-- ---------------------------------------------------------------------------
create function public.accept_invitation()
returns void
language sql
security definer
set search_path = ''
as $$
  update public.club_members
     set status = 'active'
   where user_id = (select auth.uid())
     and status = 'invited';
$$;

-- ---------------------------------------------------------------------------
-- Ops helper (service role / SQL editor only): create a club with its first
-- admin. The admin's auth user must already exist (invite them from the
-- Supabase dashboard first). Idempotent per (club name, admin).
-- ---------------------------------------------------------------------------
create function public.bootstrap_club(p_club_name text, p_admin_email text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_club_id uuid;
  v_user_id uuid;
begin
  select id into v_user_id from public.profiles where lower(email) = lower(p_admin_email);
  if v_user_id is null then
    raise exception 'No user with email %; invite them in Supabase Auth first', p_admin_email;
  end if;

  select id into v_club_id from public.clubs where name = p_club_name;
  if v_club_id is null then
    insert into public.clubs (name) values (p_club_name) returning id into v_club_id;
    insert into public.club_settings (club_id) values (v_club_id);
  end if;

  insert into public.club_members (club_id, user_id, role, status)
  values (v_club_id, v_user_id, 'admin', 'active')
  on conflict (club_id, user_id) do update set role = 'admin', status = 'active';

  return v_club_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants (table level / column level). RLS filters rows on top of these.
-- ---------------------------------------------------------------------------
revoke all on public.clubs, public.profiles, public.club_members, public.club_settings
  from anon, authenticated;

grant select on public.clubs to authenticated;
grant update (name) on public.clubs to authenticated;

grant select on public.profiles to authenticated;
grant update (first_name, last_name, avatar_path, birthday, theme) on public.profiles to authenticated;

grant select on public.club_members to authenticated;
grant update (role, status, member_since) on public.club_members to authenticated;

grant select on public.club_settings to authenticated;
grant update (schedule) on public.club_settings to authenticated;

-- ---------------------------------------------------------------------------
-- RLS policies
-- ---------------------------------------------------------------------------
alter table public.clubs         enable row level security;
alter table public.profiles      enable row level security;
alter table public.club_members  enable row level security;
alter table public.club_settings enable row level security;

create policy "members read their club" on public.clubs
  for select to authenticated using (public.is_club_member(id));
create policy "admins update their club" on public.clubs
  for update to authenticated
  using (public.is_club_admin(id)) with check (public.is_club_admin(id));

create policy "read own and fellow members' profiles" on public.profiles
  for select to authenticated
  using (id = (select auth.uid()) or public.shares_club_with(id));
create policy "update own profile" on public.profiles
  for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy "read own membership" on public.club_members
  for select to authenticated using (user_id = (select auth.uid()));
create policy "members read club roster" on public.club_members
  for select to authenticated using (public.is_club_member(club_id));
create policy "admins manage memberships" on public.club_members
  for update to authenticated
  using (public.is_club_admin(club_id)) with check (public.is_club_admin(club_id));

create policy "members read settings" on public.club_settings
  for select to authenticated using (public.is_club_member(club_id));
create policy "admins update settings" on public.club_settings
  for update to authenticated
  using (public.is_club_admin(club_id)) with check (public.is_club_admin(club_id));

-- ---------------------------------------------------------------------------
-- Storage: private avatars bucket. Path convention: {user_id}/{file}.
-- Readable by the owner and fellow club members (signed URLs), writable by owner.
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', false, 2097152, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

create policy "avatars: read own and fellow members" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'avatars'
    and public.can_read_avatar_folder((storage.foldername(name))[1])
  );

create policy "avatars: owner inserts" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "avatars: owner updates" on storage.objects
  for update to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "avatars: owner deletes" on storage.objects
  for delete to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- ---------------------------------------------------------------------------
-- Function privileges: nothing is callable unless granted here. Trigger
-- functions need no grant (triggers don't check EXECUTE on firing).
-- bootstrap_club stays service-role/SQL-editor only.
-- ---------------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function
  public.is_club_member(uuid),
  public.is_club_admin(uuid),
  public.shares_club_with(uuid),
  public.can_read_avatar_folder(text),
  public.accept_invitation()
to authenticated;
