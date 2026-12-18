-- Private and temporary channels (2026-12-18).
--
-- Visibility: a channel is for everyone in the club (as before) or for selected members
--   ('members'). Membership lives in chat_channel_members.is_member. Admins see every
--   channel but only get pushes from private channels they're members of.
-- Any active member can create channels. Admins and the creator can change a channel's
--   members, visibility and expiry. The club's four channels (General, Meet, Trips and
--   activities, Announcements) always stay for everyone and permanent.
-- Temporary: expires_at. A day before, the channel gets a notice; at expiry it's deleted
--   with its messages, reactions and polls. Its photo files go into storage_cleanup,
--   which dispatch-push empties through the Storage API (the database may not delete
--   stored files itself).

alter table public.chat_channels
  add column visibility text not null default 'everyone' check (visibility in ('everyone', 'members')),
  add column expires_at timestamptz,
  add column expiry_warned boolean not null default false;
alter table public.chat_channel_members
  add column is_member boolean not null default false;
create index chat_channels_expires_idx on public.chat_channels (expires_at) where expires_at is not null;
create index chat_channel_members_member_idx on public.chat_channel_members (user_id) where is_member;

-- -----------------------------------------------------------------------------
-- Access helpers
-- -----------------------------------------------------------------------------
create function public.channel_is_protected(p_slug text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_slug in ('general', 'weekly', 'trips', 'announcements');
$$;

-- Can the caller see (read/post in) this channel?
create function public.can_see_channel(p_channel_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.chat_channels c
    join public.club_members me
      on me.club_id = c.club_id and me.user_id = (select auth.uid()) and me.status in ('active', 'paused')
    where c.id = p_channel_id
      and (c.visibility = 'everyone'
           or me.role = 'admin'
           or exists (select 1 from public.chat_channel_members cm
                      where cm.channel_id = c.id and cm.user_id = me.user_id and cm.is_member))
  );
$$;

-- Admins, or the channel's creator while an active member.
create function public.can_manage_channel(p_channel_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.chat_channels c
    join public.club_members me
      on me.club_id = c.club_id and me.user_id = (select auth.uid()) and me.status = 'active'
    where c.id = p_channel_id
      and (me.role = 'admin' or c.created_by = me.user_id)
  );
$$;

-- Active members who follow the channel (pushes, poll and reaction notices):
-- everyone for public channels, the picked members for private ones.
create function public.channel_audience(p_channel_id uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(m.user_id), '{}')
  from public.chat_channels c
  join public.club_members m on m.club_id = c.club_id and m.status = 'active'
  where c.id = p_channel_id
    and (c.visibility = 'everyone'
         or exists (select 1 from public.chat_channel_members cm
                    where cm.channel_id = c.id and cm.user_id = m.user_id and cm.is_member));
$$;

create function public.can_see_poll(p_poll_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.polls p
    where p.id = p_poll_id
      and case when p.channel_id is null then public.is_club_member(p.club_id)
               else public.can_see_channel(p.channel_id) end
  );
$$;

-- -----------------------------------------------------------------------------
-- Read policies follow channel visibility
-- -----------------------------------------------------------------------------
drop policy "members read channels" on public.chat_channels;
create policy "members read visible channels" on public.chat_channels
  for select to authenticated using (public.can_see_channel(id));

drop policy "members read messages" on public.chat_messages;
create policy "members read messages in visible channels" on public.chat_messages
  for select to authenticated using (public.can_see_channel(channel_id));

drop policy "members read reactions" on public.chat_reactions;
create policy "members read reactions in visible channels" on public.chat_reactions
  for select to authenticated using (public.can_see_channel(channel_id));

drop policy "members read polls" on public.polls;
create policy "members read visible polls" on public.polls
  for select to authenticated using (
    case when channel_id is null then public.is_club_member(club_id) else public.can_see_channel(channel_id) end);
drop policy "members read poll options" on public.poll_options;
create policy "members read visible poll options" on public.poll_options
  for select to authenticated using (public.can_see_poll(poll_id));
drop policy "members read poll votes" on public.poll_votes;
create policy "members read visible poll votes" on public.poll_votes
  for select to authenticated using (public.can_see_poll(poll_id));

-- Members of a private channel can see who else is in it.
create policy "see members of visible channels" on public.chat_channel_members
  for select to authenticated using (is_member and public.can_see_channel(channel_id));

-- -----------------------------------------------------------------------------
-- Photos and typing follow channel visibility
-- -----------------------------------------------------------------------------
create or replace function public.can_access_chat_photo(p_name text, p_write boolean)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_parts   text[] := storage.foldername(p_name);
  v_channel uuid;
begin
  if coalesce(array_length(v_parts, 1), 0) < 3
     or v_parts[1] !~ '^[0-9a-f-]{36}$' or v_parts[2] !~ '^[0-9a-f-]{36}$' then
    return false;
  end if;
  v_channel := v_parts[2]::uuid;
  if not exists (select 1 from public.chat_channels c
                 where c.id = v_channel and c.club_id = v_parts[1]::uuid)
     or not coalesce(public.can_see_channel(v_channel), false) then
    return false;
  end if;
  if p_write then
    return v_parts[3] = (select auth.uid())::text
       and not exists (select 1 from public.chat_channels c where c.id = v_channel and c.is_archived);
  end if;
  return true;
end;
$$;

create or replace function public.can_use_typing_topic(p_topic text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.chat_channels c
    where p_topic = 'typing:' || c.id::text
      and public.can_see_channel(c.id)
  );
$$;

-- -----------------------------------------------------------------------------
-- Creating and managing channels
-- -----------------------------------------------------------------------------
drop function public.create_channel(uuid, text, text);

-- p_member_ids null = everyone; otherwise only those members (the creator is always in).
-- p_expires_days null = permanent; otherwise deleted after 1–365 days.
create function public.create_channel(
  p_club_id      uuid,
  p_name         text,
  p_description  text,
  p_member_ids   uuid[] default null,
  p_expires_days int default null
)
returns public.chat_channels
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_slug    text;
  v_channel public.chat_channels;
begin
  if not exists (select 1 from public.club_members
                 where club_id = p_club_id and user_id = v_uid and status = 'active') then
    raise exception 'Only active club members can create channels' using errcode = '42501';
  end if;
  if char_length(btrim(coalesce(p_name, ''))) not between 1 and 60 then
    raise exception 'Channel names are 1–60 characters' using errcode = 'P0001';
  end if;
  if p_expires_days is not null and p_expires_days not between 1 and 365 then
    raise exception 'A temporary channel lasts 1–365 days' using errcode = 'P0001';
  end if;
  v_slug := left(trim(both '-' from regexp_replace(lower(btrim(p_name)), '[^a-z0-9]+', '-', 'g')), 32);
  if v_slug = '' then
    v_slug := 'channel';
  end if;
  if exists (select 1 from public.chat_channels where club_id = p_club_id and slug = v_slug)
     or public.channel_is_protected(v_slug) then
    v_slug := left(v_slug, 32) || '-' || substr(md5(random()::text), 1, 4);
  end if;

  insert into public.chat_channels (club_id, slug, name, description, kind, position, created_by,
                                    visibility, expires_at)
  values (p_club_id, v_slug, btrim(p_name), left(coalesce(btrim(p_description), ''), 200), 'public', 100, v_uid,
          case when p_member_ids is null then 'everyone' else 'members' end,
          case when p_expires_days is null then null else now() + make_interval(days => p_expires_days) end)
  returning * into v_channel;

  if p_member_ids is not null then
    perform public.set_channel_member_rows(v_channel, p_member_ids || v_uid);
  end if;
  return v_channel;
end;
$$;

-- Internal: make exactly these club members the channel's members.
create function public.set_channel_member_rows(p_channel public.chat_channels, p_user_ids uuid[])
returns void
language sql
security definer
set search_path = ''
as $$
  update public.chat_channel_members set is_member = false
   where channel_id = p_channel.id and is_member
     and not (user_id = any (p_user_ids));
  insert into public.chat_channel_members (channel_id, user_id, is_member)
  select p_channel.id, m.user_id, true
  from public.club_members m
  where m.club_id = p_channel.club_id and m.status in ('active', 'paused')
    and m.user_id = any (p_user_ids)
  on conflict (channel_id, user_id) do update set is_member = true;
$$;

-- p_member_ids null = everyone; otherwise exactly those members (+ the caller unless admin).
create function public.set_channel_access(p_channel_id uuid, p_member_ids uuid[])
returns public.chat_channels
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_channel public.chat_channels;
  v_ids     uuid[] := p_member_ids;
begin
  select * into v_channel from public.chat_channels where id = p_channel_id;
  if v_channel.id is null or not coalesce(public.can_manage_channel(v_channel.id), false) then
    raise exception 'Only admins and the channel''s creator can change it' using errcode = '42501';
  end if;
  if public.channel_is_protected(v_channel.slug) or v_channel.kind = 'announcements' then
    raise exception 'The % channel is always for everyone', v_channel.name using errcode = 'P0001';
  end if;

  if v_ids is null then
    update public.chat_channels set visibility = 'everyone' where id = v_channel.id returning * into v_channel;
    update public.chat_channel_members set is_member = false where channel_id = v_channel.id and is_member;
    return v_channel;
  end if;
  -- Don't lock yourself out unless you're an admin (admins see every channel).
  if not coalesce(public.is_club_admin(v_channel.club_id), false) then
    v_ids := v_ids || (select auth.uid());
  end if;
  if not exists (select 1 from public.club_members m
                 where m.club_id = v_channel.club_id and m.status in ('active', 'paused')
                   and m.user_id = any (v_ids)) then
    raise exception 'Pick at least one member' using errcode = 'P0001';
  end if;
  update public.chat_channels set visibility = 'members' where id = v_channel.id returning * into v_channel;
  perform public.set_channel_member_rows(v_channel, v_ids);
  return v_channel;
end;
$$;

-- p_days null = permanent; otherwise deleted that many days from now (1–365).
create function public.set_channel_expiry(p_channel_id uuid, p_days int)
returns public.chat_channels
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_channel public.chat_channels;
begin
  select * into v_channel from public.chat_channels where id = p_channel_id;
  if v_channel.id is null or not coalesce(public.can_manage_channel(v_channel.id), false) then
    raise exception 'Only admins and the channel''s creator can change it' using errcode = '42501';
  end if;
  if public.channel_is_protected(v_channel.slug) or v_channel.kind = 'announcements' then
    raise exception 'The % channel is permanent', v_channel.name using errcode = 'P0001';
  end if;
  if p_days is not null and p_days not between 1 and 365 then
    raise exception 'A temporary channel lasts 1–365 days' using errcode = 'P0001';
  end if;
  update public.chat_channels
     set expires_at = case when p_days is null then null else now() + make_interval(days => p_days) end,
         expiry_warned = false
   where id = v_channel.id
  returning * into v_channel;
  return v_channel;
end;
$$;

-- Never make the club's own channels private or temporary, however they're written.
create function public.chat_channels_protect()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.channel_is_protected(new.slug) or new.kind = 'announcements' then
    new.visibility := 'everyone';
    new.expires_at := null;
  end if;
  return new;
end;
$$;
create trigger chat_channels_protect before insert or update on public.chat_channels
  for each row execute function public.chat_channels_protect();

-- -----------------------------------------------------------------------------
-- Expiry: a notice a day before, then delete. Photo files go to storage_cleanup.
-- -----------------------------------------------------------------------------
create table public.storage_cleanup (
  id          bigint generated always as identity primary key,
  bucket      text not null,
  name        text not null,
  attempts    int not null default 0,
  last_error  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (bucket, name)
);
create trigger storage_cleanup_updated_at before update on public.storage_cleanup
  for each row execute function public.set_updated_at();
alter table public.storage_cleanup enable row level security;
-- No client access: only the dispatch function (service role, with the Vault secret).
create policy "no client access" on public.storage_cleanup
  for select to authenticated using (false);

create function public.run_channel_expiry(p_now timestamptz default now())
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_channel public.chat_channels;
  v_tz      text;
  v_deleted int := 0;
begin
  -- Notice in the channel a day before.
  for v_channel in
    select * from public.chat_channels
     where expires_at is not null and not expiry_warned
       and expires_at > p_now and expires_at <= p_now + interval '1 day'
  loop
    select timezone into v_tz from public.clubs where id = v_channel.club_id;
    insert into public.chat_messages (channel_id, club_id, kind, body)
    values (v_channel.id, v_channel.club_id, 'system',
            'This temporary channel will be deleted on '
            || to_char(v_channel.expires_at at time zone coalesce(v_tz, 'Europe/Vilnius'), 'FMDD Mon, HH24:MI')
            || '. Save anything you want to keep.');
    update public.chat_channels set expiry_warned = true where id = v_channel.id;
  end loop;

  -- Delete expired channels (messages, reactions and polls cascade).
  for v_channel in
    select * from public.chat_channels where expires_at is not null and expires_at <= p_now
  loop
    insert into public.storage_cleanup (bucket, name)
    select o.bucket_id, o.name from storage.objects o
     where o.bucket_id = 'chat-photos' and o.name like v_channel.club_id || '/' || v_channel.id || '/%'
    on conflict do nothing;
    delete from public.chat_channels where id = v_channel.id;
    v_deleted := v_deleted + 1;
  end loop;

  if exists (select 1 from public.storage_cleanup) then
    perform public.kick_push_dispatch();
  end if;
  return v_deleted;
end;
$$;

select cron.schedule('ganggang-channel-expiry', '*/15 * * * *', 'select public.run_channel_expiry()');

-- Used by dispatch-push (service role) to remove stored files.
create function public.claim_storage_cleanup(p_secret text, p_limit int default 200)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rows jsonb;
begin
  perform public.check_dispatch_secret(p_secret);
  with picked as (
    select id from public.storage_cleanup
     where attempts < 10
     order by id
     limit least(greatest(coalesce(p_limit, 200), 1), 1000)
     for update skip locked
  ), bumped as (
    update public.storage_cleanup s set attempts = attempts + 1
      from picked where s.id = picked.id
    returning s.id, s.bucket, s.name
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'bucket', bucket, 'name', name)), '[]')
    into v_rows from bumped;
  return v_rows;
end;
$$;

create function public.complete_storage_cleanup(p_secret text, p_done bigint[], p_error text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.check_dispatch_secret(p_secret);
  delete from public.storage_cleanup where id = any (coalesce(p_done, '{}'));
  if p_error is not null then
    update public.storage_cleanup set last_error = left(p_error, 500)
     where id not in (select unnest(coalesce(p_done, '{}'))) and attempts > 0;
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- Existing functions: channel visibility instead of club membership.
-- Bodies are unchanged except for the access lines.
-- -----------------------------------------------------------------------------
-- chat_overview: only channels you can see; adds visibility, expiry and membership.
CREATE OR REPLACE FUNCTION public.chat_overview(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(jsonb_agg(row_to_json(x)::jsonb order by x.position, x.name), '[]')
  from (
    select c.id, c.slug, c.name, c.description, c.kind, c.position, c.is_archived,
           c.visibility, c.expires_at, c.created_by,
           coalesce(cm.muted, false) as muted,
           coalesce(cm.is_member, false) as is_member,
           (select count(*)::int from public.chat_messages m
             where m.channel_id = c.id and m.deleted_at is null
               and m.sender_id is distinct from (select auth.uid())
               and m.created_at > coalesce(rs.last_read_at, me.created_at)) as unread,
           (select jsonb_build_object('body', left(m.body, 140), 'kind', m.kind, 'created_at', m.created_at,
                                      'deleted', m.deleted_at is not null,
                                      'sender_first_name', coalesce(nullif(btrim(p.nickname), ''), p.first_name))
              from public.chat_messages m left join public.profiles p on p.id = m.sender_id
             where m.channel_id = c.id order by m.created_at desc limit 1) as last_message
    from public.chat_channels c
    join public.club_members me
      on me.club_id = c.club_id and me.user_id = (select auth.uid()) and me.status in ('active', 'paused')
    left join public.chat_channel_members cm on cm.channel_id = c.id and cm.user_id = me.user_id
    left join public.chat_read_states rs on rs.channel_id = c.id and rs.user_id = me.user_id
    where c.club_id = p_club_id and public.can_see_channel(c.id)
  ) x;
$function$;

-- check_poll_writable: chat polls follow channel visibility.
CREATE OR REPLACE FUNCTION public.check_poll_writable(p_poll polls)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if p_poll.id is null or not coalesce(
       case when p_poll.channel_id is null then public.is_club_member(p_poll.club_id)
            else public.can_see_channel(p_poll.channel_id) end, false) then
    raise exception 'Poll not found' using errcode = '42501';
  end if;
  if not public.poll_is_open(p_poll) then
    raise exception 'This poll is closed' using errcode = 'P0001';
  end if;
  if p_poll.channel_id is not null and exists (
       select 1 from public.chat_channels where id = p_poll.channel_id and is_archived) then
    raise exception 'This channel is archived' using errcode = 'P0001';
  end if;
end;
$function$;

-- mark_channel_read: channel visibility.
CREATE OR REPLACE FUNCTION public.mark_channel_read(p_channel_id uuid, p_at timestamp with time zone DEFAULT now())
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not coalesce(public.can_see_channel(p_channel_id), false) then
    raise exception 'Channel not found' using errcode = '42501';
  end if;
  insert into public.chat_read_states (channel_id, user_id, last_read_at)
  values (p_channel_id, (select auth.uid()), least(coalesce(p_at, now()), now()))
  on conflict (channel_id, user_id) do update
    set last_read_at = greatest(public.chat_read_states.last_read_at, excluded.last_read_at);
end;
$function$;

-- set_channel_muted: channel visibility.
CREATE OR REPLACE FUNCTION public.set_channel_muted(p_channel_id uuid, p_muted boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not coalesce(public.can_see_channel(p_channel_id), false) then
    raise exception 'Channel not found' using errcode = '42501';
  end if;
  insert into public.chat_channel_members (channel_id, user_id, muted)
  values (p_channel_id, (select auth.uid()), coalesce(p_muted, false))
  on conflict (channel_id, user_id) do update set muted = excluded.muted;
end;
$function$;

-- update_channel: admins or the creator; the four club channels can't be archived.
CREATE OR REPLACE FUNCTION public.update_channel(p_channel_id uuid, p_name text, p_description text, p_archived boolean)
 RETURNS chat_channels
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_channel public.chat_channels;
begin
  select * into v_channel from public.chat_channels where id = p_channel_id;
  if v_channel.id is null or not public.can_manage_channel(v_channel.id) then
    raise exception 'Only admins and the channel''s creator can change it' using errcode = '42501';
  end if;
  if coalesce(p_archived, false) and public.channel_is_protected(v_channel.slug) then
    raise exception 'The % channel can''t be archived', v_channel.name using errcode = 'P0001';
  end if;
  update public.chat_channels
     set name = btrim(p_name), description = coalesce(btrim(p_description), ''), is_archived = coalesce(p_archived, false)
   where id = p_channel_id
  returning * into v_channel;
  return v_channel;
end;
$function$;

-- create_poll: chat polls follow channel visibility.
CREATE OR REPLACE FUNCTION public.create_poll(p_club_id uuid, p_request_id uuid, p_channel_id uuid, p_event_id uuid, p_question text, p_options text[], p_closes_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS polls
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid     uuid := (select auth.uid());
  v_poll    public.polls;
  v_channel public.chat_channels;
  v_event   public.events;
  v_labels  text[];
  v_name    text;
  v_users   uuid[];
begin
  select * into v_poll from public.polls where request_id = p_request_id;
  if v_poll.id is not null then
    if v_poll.created_by is distinct from v_uid then
      raise exception 'Duplicate request' using errcode = '42501';
    end if;
    return v_poll;
  end if;

  if not coalesce(public.is_club_member(p_club_id), false) then
    raise exception 'Not a member of this club' using errcode = '42501';
  end if;
  if num_nonnulls(p_channel_id, p_event_id) <> 1 then
    raise exception 'A poll belongs to a channel or an event' using errcode = 'P0001';
  end if;

  if p_channel_id is not null then
    select * into v_channel from public.chat_channels where id = p_channel_id and club_id = p_club_id;
    if v_channel.id is null or not coalesce(public.can_see_channel(v_channel.id), false) then
      raise exception 'Channel not found' using errcode = '42501';
    end if;
    if v_channel.is_archived then
      raise exception 'This channel is archived' using errcode = 'P0001';
    end if;
    if v_channel.kind = 'announcements' and not public.is_club_admin(p_club_id) then
      raise exception 'Only admins can post in announcements' using errcode = '42501';
    end if;
  else
    select * into v_event from public.events where id = p_event_id and club_id = p_club_id;
    if v_event.id is null or not coalesce(public.can_manage_event(v_event), false) then
      raise exception 'Only the event''s organizer or an admin can add polls to it' using errcode = '42501';
    end if;
    if v_event.status = 'cancelled' then
      raise exception 'This event was cancelled' using errcode = 'P0001';
    end if;
  end if;

  -- Trimmed, non-empty, unique (case-insensitive), in the given order.
  select coalesce(array_agg(l order by first_pos), '{}') into v_labels
  from (
    select (array_agg(l order by ord))[1] as l, min(ord) as first_pos
    from unnest(coalesce(p_options, '{}')) with ordinality as t(raw, ord),
         lateral (select btrim(raw) as l) x
    where l <> ''
    group by lower(l)
  ) d;
  if cardinality(v_labels) < 2 or cardinality(v_labels) > 10 then
    raise exception 'A poll needs 2 to 10 different options' using errcode = 'P0001';
  end if;
  if exists (select 1 from unnest(v_labels) l where char_length(l) > 100) then
    raise exception 'Options can be at most 100 characters' using errcode = 'P0001';
  end if;
  if char_length(btrim(coalesce(p_question, ''))) not between 1 and 200 then
    raise exception 'The question must be 1 to 200 characters' using errcode = 'P0001';
  end if;
  if p_closes_at is not null and (p_closes_at < now() + interval '5 minutes' or p_closes_at > now() + interval '90 days') then
    raise exception 'The deadline must be between 5 minutes and 90 days from now' using errcode = 'P0001';
  end if;

  insert into public.polls (club_id, channel_id, event_id, request_id, created_by, question, closes_at)
  values (p_club_id, p_channel_id, p_event_id, p_request_id, v_uid, btrim(p_question), p_closes_at)
  returning * into v_poll;

  insert into public.poll_options (poll_id, club_id, label, position, created_by)
  select v_poll.id, p_club_id, l, ord::int, v_uid
  from unnest(v_labels) with ordinality as t(l, ord);

  v_name := coalesce(public.member_short_name(v_uid), 'A member');

  if v_channel.id is not null then
    insert into public.chat_messages (channel_id, club_id, kind, body, payload)
    values (v_channel.id, p_club_id, 'system', left(v_name || ' started a poll: ' || v_poll.question, 4000),
            jsonb_build_object('poll_id', v_poll.id));
    -- The channel's audience except the creator and people who muted the channel.
    select coalesce(array_agg(u), '{}') into v_users
    from unnest(public.channel_audience(v_channel.id)) u
    where u <> v_uid
      and not exists (select 1 from public.chat_channel_members cm
                      where cm.channel_id = v_channel.id and cm.user_id = u and cm.muted);
    perform public.enqueue_notifications(
      p_club_id, v_users, 'poll', v_name || ' started a poll',
      left(v_poll.question, 500), '/chat/' || v_channel.slug, 'poll:' || v_poll.id);
  else
    perform public.enqueue_notifications(
      p_club_id, public.event_audience(v_event), 'poll', 'New poll: ' || left(v_event.title, 100),
      left(v_poll.question, 500), '/events/' || v_event.id, 'poll:' || v_poll.id);
  end if;
  return v_poll;
end;
$function$;

-- set_reaction: channel visibility; only notify authors still in the channel.
CREATE OR REPLACE FUNCTION public.set_reaction(p_message_id uuid, p_emoji text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid     uuid := (select auth.uid());
  v_emoji   text := nullif(btrim(coalesce(p_emoji, '')), '');
  v_msg     public.chat_messages;
  v_channel public.chat_channels;
  v_muted   boolean;
begin
  select * into v_msg from public.chat_messages where id = p_message_id;
  if v_msg.id is null or not coalesce(public.can_see_channel(v_msg.channel_id), false) then
    raise exception 'Message not found' using errcode = 'P0001';
  end if;
  if v_msg.deleted_at is not null then
    raise exception 'This message was deleted' using errcode = 'P0001';
  end if;
  select * into v_channel from public.chat_channels where id = v_msg.channel_id;
  if v_channel.is_archived then
    raise exception 'This channel is archived' using errcode = 'P0001';
  end if;
  -- Emoji only: short, no letters, spaces or markup characters.
  if v_emoji is not null and (char_length(v_emoji) > 32 or v_emoji ~ '[[:space:]A-Za-z<>"''&]') then
    raise exception 'Not an emoji' using errcode = 'P0001';
  end if;

  insert into public.chat_reactions (message_id, user_id, channel_id, club_id, emoji)
  values (v_msg.id, v_uid, v_msg.channel_id, v_msg.club_id, v_emoji)
  on conflict (message_id, user_id) do update set emoji = excluded.emoji
    where public.chat_reactions.emoji is distinct from excluded.emoji;

  -- Tell the author (once per reacting person), unless they muted the channel.
  if v_emoji is not null and v_msg.kind = 'user' and v_msg.sender_id is not null
     and v_msg.sender_id <> v_uid then
    select muted into v_muted from public.chat_channel_members
     where channel_id = v_msg.channel_id and user_id = v_msg.sender_id;
    if not coalesce(v_muted, false)
       and v_msg.sender_id = any (public.channel_audience(v_msg.channel_id)) then
      perform public.enqueue_notifications(
        v_msg.club_id, array[v_msg.sender_id], 'reaction',
        coalesce(public.member_short_name(v_uid), 'Someone') || ' reacted ' || v_emoji,
        left(v_msg.body, 120),
        '/chat/' || v_channel.slug,
        'reaction:' || v_msg.id || ':' || v_uid);
    end if;
  end if;
end;
$function$;

-- send_message: channel visibility.
CREATE OR REPLACE FUNCTION public.send_message(p_channel_id uuid, p_body text, p_client_id uuid DEFAULT NULL::uuid, p_photos jsonb DEFAULT '[]'::jsonb)
 RETURNS chat_messages
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid     uuid := (select auth.uid());
  v_channel public.chat_channels;
  v_msg     public.chat_messages;
  v_name    text;
  v_photos  jsonb := '[]';
  v_photo   jsonb;
  v_prefix  text;
begin
  if p_client_id is not null then
    select * into v_msg from public.chat_messages where client_id = p_client_id;
    if v_msg.id is not null then
      if v_msg.sender_id is distinct from v_uid then
        raise exception 'Duplicate request' using errcode = '42501';
      end if;
      return v_msg;
    end if;
  end if;

  select * into v_channel from public.chat_channels where id = p_channel_id;
  if v_channel.id is null or not coalesce(public.can_see_channel(v_channel.id), false) then
    raise exception 'Channel not found' using errcode = '42501';
  end if;
  if v_channel.is_archived then
    raise exception 'This channel is archived' using errcode = 'P0001';
  end if;
  if v_channel.kind = 'announcements' and not public.is_club_admin(v_channel.club_id) then
    raise exception 'Only admins can post announcements' using errcode = '42501';
  end if;

  -- Photos: [{path, w, h}], max 2, uploaded by the sender into this channel's folder.
  if p_photos is not null and p_photos <> '[]'::jsonb then
    if jsonb_typeof(p_photos) <> 'array' or jsonb_array_length(p_photos) > 2 then
      raise exception 'Up to 2 photos per message' using errcode = 'P0001';
    end if;
    v_prefix := v_channel.club_id || '/' || v_channel.id || '/' || v_uid || '/';
    for v_photo in select value from jsonb_array_elements(p_photos) loop
      if jsonb_typeof(v_photo) <> 'object'
         or coalesce(v_photo ->> 'path', '') !~ ('^' || v_prefix || '[A-Za-z0-9_-]+\.(webp|jpg|jpeg|png)$')
         or not exists (select 1 from storage.objects o
                        where o.bucket_id = 'chat-photos' and o.name = v_photo ->> 'path') then
        raise exception 'Photo not found' using errcode = 'P0001';
      end if;
      v_photos := v_photos || jsonb_build_array(jsonb_build_object(
        'path', v_photo ->> 'path',
        'w', least(greatest(coalesce((v_photo ->> 'w')::int, 1), 1), 10000),
        'h', least(greatest(coalesce((v_photo ->> 'h')::int, 1), 1), 10000)));
    end loop;
  end if;

  if char_length(btrim(coalesce(p_body, ''))) = 0 and v_photos = '[]'::jsonb then
    raise exception 'Message is empty' using errcode = 'P0001';
  end if;

  insert into public.chat_messages (channel_id, club_id, sender_id, body, client_id, photos)
  values (p_channel_id, v_channel.club_id, v_uid, btrim(coalesce(p_body, '')), p_client_id, v_photos)
  returning * into v_msg;

  -- Sending marks the channel read for the sender.
  insert into public.chat_read_states (channel_id, user_id, last_read_at)
  values (p_channel_id, v_uid, v_msg.created_at)
  on conflict (channel_id, user_id) do update
    set last_read_at = greatest(public.chat_read_states.last_read_at, excluded.last_read_at);

  if v_channel.kind = 'announcements' then
    v_name := coalesce(public.member_short_name(v_uid), 'An admin');
    perform public.enqueue_notifications(
      v_channel.club_id, array_remove(public.active_member_ids(v_channel.club_id), v_uid), 'announcement',
      'Announcement from ' || v_name, left(public.message_preview(v_msg), 500),
      '/chat/' || v_channel.slug, 'announcement:' || v_msg.id);
  end if;
  return v_msg;
end;
$function$;

-- edit_message: channel visibility.
CREATE OR REPLACE FUNCTION public.edit_message(p_message_id uuid, p_body text)
 RETURNS chat_messages
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_msg public.chat_messages;
begin
  update public.chat_messages
     set body = btrim(coalesce(p_body, '')), edited_at = now()
   where id = p_message_id and sender_id = (select auth.uid()) and kind = 'user' and deleted_at is null
     and public.can_see_channel(channel_id)
     and (char_length(btrim(coalesce(p_body, ''))) > 0 or jsonb_array_length(photos) > 0)
  returning * into v_msg;
  if v_msg.id is null then
    if char_length(btrim(coalesce(p_body, ''))) = 0 then
      raise exception 'Message is empty' using errcode = 'P0001';
    end if;
    raise exception 'You can only edit your own messages' using errcode = '42501';
  end if;
  return v_msg;
end;
$function$;

-- chat_enqueue_push: only the channel's audience.
CREATE OR REPLACE FUNCTION public.chat_enqueue_push()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_channel public.chat_channels;
  v_sender  text;
begin
  if new.kind <> 'user' then
    return new;
  end if;
  select * into v_channel from public.chat_channels where id = new.channel_id;
  if v_channel.kind = 'announcements' then
    return new;
  end if;
  v_sender := coalesce(public.member_short_name(new.sender_id), 'Someone');

  insert into public.notification_deliveries (club_id, user_id, chat_message_id, collapse_key, title, body, url)
  select new.club_id, m.user_id, new.id, 'chat:' || replace(new.channel_id::text, '-', ''),
         v_sender || ' in ' || v_channel.name, left(public.message_preview(new), 200), '/chat/' || v_channel.slug
  from public.club_members m
  where m.club_id = new.club_id and m.status = 'active'
    and m.user_id = any (public.channel_audience(new.channel_id))
    and m.user_id is distinct from new.sender_id
    and public.wants_push(m.user_id, 'chat_message')
    and not exists (select 1 from public.chat_channel_members cm
                    where cm.channel_id = new.channel_id and cm.user_id = m.user_id and cm.muted)
    and not exists (select 1 from public.chat_read_states rs
                    where rs.channel_id = new.channel_id and rs.user_id = m.user_id
                      and rs.last_read_at >= now() - interval '30 seconds')
  on conflict do nothing;
  return new;
end;
$function$;

-- -----------------------------------------------------------------------------
-- Function privileges
-- -----------------------------------------------------------------------------
revoke execute on function
  public.channel_is_protected(text),
  public.can_see_channel(uuid),
  public.can_manage_channel(uuid),
  public.channel_audience(uuid),
  public.can_see_poll(uuid),
  public.create_channel(uuid, text, text, uuid[], int),
  public.set_channel_member_rows(public.chat_channels, uuid[]),
  public.set_channel_access(uuid, uuid[]),
  public.set_channel_expiry(uuid, int),
  public.chat_channels_protect(),
  public.run_channel_expiry(timestamptz),
  public.claim_storage_cleanup(text, int),
  public.complete_storage_cleanup(text, bigint[], text)
from public, anon, authenticated;
-- can_see_channel / can_see_poll / can_manage_channel run inside RLS policies as the caller.
grant execute on function
  public.can_see_channel(uuid),
  public.can_see_poll(uuid),
  public.can_manage_channel(uuid),
  public.create_channel(uuid, text, text, uuid[], int),
  public.set_channel_access(uuid, uuid[]),
  public.set_channel_expiry(uuid, int)
to authenticated;
grant execute on function
  public.claim_storage_cleanup(text, int),
  public.complete_storage_cleanup(text, bigint[], text)
to service_role;
