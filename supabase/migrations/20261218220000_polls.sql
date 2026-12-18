-- Polls (2026-12-18).
-- A poll lives in a chat channel (pinned above the composer until resolved) or on an
-- event page. Always multiple choice; members can add options and change their votes;
-- everyone sees who voted for what. The creator or an admin resolves it, or it closes
-- by itself at an optional deadline.
--
-- Writes go through RPCs only: create_poll, add_poll_option, set_poll_vote,
-- resolve_poll, delete_poll. Clients have SELECT on the three tables (club members).

-- -----------------------------------------------------------------------------
-- Tables
-- -----------------------------------------------------------------------------
create table public.polls (
  id           uuid primary key default gen_random_uuid(),
  club_id      uuid not null references public.clubs (id) on delete cascade,
  channel_id   uuid references public.chat_channels (id) on delete cascade,
  event_id     uuid references public.events (id) on delete cascade,
  -- Client-generated; a retried create returns the same poll.
  request_id   uuid not null unique,
  created_by   uuid references public.profiles (id) on delete set null,
  question     text not null check (char_length(btrim(question)) between 1 and 200),
  closes_at    timestamptz,
  resolved_at  timestamptz,
  -- Null with resolved_at set: closed by its deadline.
  resolved_by  uuid references public.profiles (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint polls_one_home check (num_nonnulls(channel_id, event_id) = 1)
);
create index polls_channel_open_idx on public.polls (channel_id, created_at) where resolved_at is null;
create index polls_event_idx on public.polls (event_id, created_at);
create index polls_due_idx on public.polls (closes_at) where resolved_at is null and closes_at is not null;
create index polls_created_by_idx on public.polls (created_by);
create trigger polls_updated_at before update on public.polls
  for each row execute function public.set_updated_at();

create table public.poll_options (
  id          uuid primary key default gen_random_uuid(),
  poll_id     uuid not null references public.polls (id) on delete cascade,
  club_id     uuid not null references public.clubs (id) on delete cascade,
  label       text not null check (char_length(btrim(label)) between 1 and 100),
  position    int not null,
  created_by  uuid references public.profiles (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create unique index poll_options_poll_label_key on public.poll_options (poll_id, lower(btrim(label)));
create index poll_options_poll_idx on public.poll_options (poll_id, position);
create index poll_options_club_idx on public.poll_options (club_id);
create trigger poll_options_updated_at before update on public.poll_options
  for each row execute function public.set_updated_at();

create table public.poll_votes (
  option_id   uuid not null references public.poll_options (id) on delete cascade,
  poll_id     uuid not null references public.polls (id) on delete cascade,
  club_id     uuid not null references public.clubs (id) on delete cascade,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (option_id, user_id)
);
create index poll_votes_poll_idx on public.poll_votes (poll_id);
create index poll_votes_user_idx on public.poll_votes (user_id);
create index poll_votes_club_idx on public.poll_votes (club_id);
create trigger poll_votes_updated_at before update on public.poll_votes
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- Notification category "poll" (new polls)
-- -----------------------------------------------------------------------------
alter table public.notifications drop constraint notifications_category_check;
alter table public.notifications add constraint notifications_category_check check (category in (
  'availability_open', 'availability_reminder', 'organizer_assigned',
  'organizer_summary', 'organizer_replacement', 'event_created', 'event_updated',
  'event_cancelled', 'event_reminder', 'monthly_table_reminder', 'chat_message',
  'announcement', 'poll'));
alter table public.notification_preferences drop constraint notification_preferences_category_check;
alter table public.notification_preferences add constraint notification_preferences_category_check check (category in (
  'availability_open', 'availability_reminder', 'organizer_assigned',
  'organizer_summary', 'organizer_replacement', 'event_created', 'event_updated',
  'event_cancelled', 'event_reminder', 'monthly_table_reminder', 'chat_message',
  'announcement', 'poll'));

-- -----------------------------------------------------------------------------
-- Helpers (internal)
-- -----------------------------------------------------------------------------
create function public.poll_is_open(p_poll public.polls)
returns boolean
language sql
stable
set search_path = ''
as $$
  select p_poll.resolved_at is null and (p_poll.closes_at is null or p_poll.closes_at > now());
$$;

-- Who may vote / add options: members of the club, while the poll is open and (chat
-- polls) its channel isn't archived.
create function public.check_poll_writable(p_poll public.polls)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_poll.id is null or not coalesce(public.is_club_member(p_poll.club_id), false) then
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
$$;

-- "Trakai (5), Kaunas (5)" or null when nobody voted.
create function public.poll_winners(p_poll_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  with counts as (
    select o.label, o.position, count(v.user_id) as n
    from public.poll_options o
    left join public.poll_votes v on v.option_id = o.id
    where o.poll_id = p_poll_id
    group by o.id, o.label, o.position
  )
  select string_agg(label || ' (' || n || ')', ', ' order by position)
  from counts
  where n > 0 and n = (select max(n) from counts);
$$;

-- -----------------------------------------------------------------------------
-- RPCs
-- -----------------------------------------------------------------------------
-- Exactly one of p_channel_id / p_event_id. Chat polls: anyone who can post in the
-- channel. Event polls: the event's organizer or an admin.
create function public.create_poll(
  p_club_id    uuid,
  p_request_id uuid,
  p_channel_id uuid,
  p_event_id   uuid,
  p_question   text,
  p_options    text[],
  p_closes_at  timestamptz default null
)
returns public.polls
language plpgsql
security definer
set search_path = ''
as $$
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
    if v_channel.id is null then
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

  select coalesce(nullif(btrim(first_name), ''), 'A member') into v_name from public.profiles where id = v_uid;

  if v_channel.id is not null then
    insert into public.chat_messages (channel_id, club_id, kind, body, payload)
    values (v_channel.id, p_club_id, 'system', left(v_name || ' started a poll: ' || v_poll.question, 4000),
            jsonb_build_object('poll_id', v_poll.id));
    -- Everyone active except the creator and people who muted the channel.
    select coalesce(array_agg(u), '{}') into v_users
    from unnest(public.active_member_ids(p_club_id)) u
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
$$;

create function public.add_poll_option(p_poll_id uuid, p_label text)
returns public.poll_options
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_poll   public.polls;
  v_option public.poll_options;
  v_label  text := btrim(coalesce(p_label, ''));
begin
  select * into v_poll from public.polls where id = p_poll_id for update;
  perform public.check_poll_writable(v_poll);
  if char_length(v_label) not between 1 and 100 then
    raise exception 'Options must be 1 to 100 characters' using errcode = 'P0001';
  end if;
  if (select count(*) from public.poll_options where poll_id = p_poll_id) >= 20 then
    raise exception 'A poll can have at most 20 options' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.poll_options where poll_id = p_poll_id and lower(btrim(label)) = lower(v_label)) then
    raise exception 'That option already exists' using errcode = 'P0001';
  end if;

  insert into public.poll_options (poll_id, club_id, label, position, created_by)
  values (p_poll_id, v_poll.club_id, v_label,
          coalesce((select max(position) from public.poll_options where poll_id = p_poll_id), 0) + 1,
          (select auth.uid()))
  returning * into v_option;
  return v_option;
end;
$$;

-- Idempotent: voting twice or un-voting a missing vote is a no-op.
create function public.set_poll_vote(p_option_id uuid, p_vote boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_option public.poll_options;
  v_poll   public.polls;
begin
  select * into v_option from public.poll_options where id = p_option_id;
  select * into v_poll from public.polls where id = v_option.poll_id;
  perform public.check_poll_writable(v_poll);

  if coalesce(p_vote, false) then
    insert into public.poll_votes (option_id, poll_id, club_id, user_id)
    values (p_option_id, v_poll.id, v_poll.club_id, (select auth.uid()))
    on conflict (option_id, user_id) do nothing;
  else
    delete from public.poll_votes where option_id = p_option_id and user_id = (select auth.uid());
  end if;
end;
$$;

create function public.resolve_poll(p_poll_id uuid)
returns public.polls
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_poll public.polls;
begin
  select * into v_poll from public.polls where id = p_poll_id for update;
  if v_poll.id is null
     or not coalesce(public.is_club_admin(v_poll.club_id)
                     or (v_poll.created_by = (select auth.uid()) and public.is_club_member(v_poll.club_id)), false) then
    raise exception 'Only the poll''s creator or an admin can resolve it' using errcode = '42501';
  end if;
  if v_poll.resolved_at is not null then
    return v_poll;
  end if;
  update public.polls set resolved_at = now(), resolved_by = (select auth.uid())
   where id = p_poll_id
  returning * into v_poll;
  return v_poll;
end;
$$;

-- For mistakes: removes the poll, its votes and its chat messages.
create function public.delete_poll(p_poll_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_poll public.polls;
begin
  select * into v_poll from public.polls where id = p_poll_id for update;
  if v_poll.id is null
     or not coalesce(public.is_club_admin(v_poll.club_id)
                     or (v_poll.created_by = (select auth.uid()) and public.is_club_member(v_poll.club_id)), false) then
    raise exception 'Only the poll''s creator or an admin can delete it' using errcode = '42501';
  end if;
  delete from public.chat_messages
   where kind = 'system' and club_id = v_poll.club_id and payload ->> 'poll_id' = v_poll.id::text;
  delete from public.polls where id = p_poll_id;
end;
$$;

-- -----------------------------------------------------------------------------
-- Closing: result post (chat polls) and deadline sweep
-- -----------------------------------------------------------------------------
create function public.polls_after_resolve()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.channel_id is not null then
    insert into public.chat_messages (channel_id, club_id, kind, body, payload)
    select c.id, c.club_id, 'system',
           left('Poll closed: ' || new.question || ' → ' || coalesce(public.poll_winners(new.id), 'no votes'), 4000),
           jsonb_build_object('poll_id', new.id)
    from public.chat_channels c
    where c.id = new.channel_id and not c.is_archived;
  end if;
  return new;
end;
$$;
create trigger polls_after_resolve after update of resolved_at on public.polls
  for each row when (old.resolved_at is null and new.resolved_at is not null)
  execute function public.polls_after_resolve();

-- Cron, every minute. Idempotent: only polls still unresolved are touched.
create function public.close_due_polls(p_now timestamptz default now())
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count int;
begin
  update public.polls set resolved_at = closes_at
   where resolved_at is null and closes_at is not null and closes_at <= p_now;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
select cron.schedule('ganggang-close-polls', '* * * * *', 'select public.close_due_polls()');

-- -----------------------------------------------------------------------------
-- Realtime, privileges, RLS
-- -----------------------------------------------------------------------------
alter publication supabase_realtime add table public.polls, public.poll_options, public.poll_votes;

revoke all on public.polls, public.poll_options, public.poll_votes from anon, authenticated;
grant select on public.polls, public.poll_options, public.poll_votes to authenticated;

alter table public.polls        enable row level security;
alter table public.poll_options enable row level security;
alter table public.poll_votes   enable row level security;

create policy "members read polls" on public.polls
  for select to authenticated using (public.is_club_member(club_id));
create policy "members read poll options" on public.poll_options
  for select to authenticated using (public.is_club_member(club_id));
create policy "members read poll votes" on public.poll_votes
  for select to authenticated using (public.is_club_member(club_id));
-- No insert/update/delete policies: writes go through the RPCs above.

revoke execute on function
  public.poll_is_open(public.polls),
  public.check_poll_writable(public.polls),
  public.poll_winners(uuid),
  public.create_poll(uuid, uuid, uuid, uuid, text, text[], timestamptz),
  public.add_poll_option(uuid, text),
  public.set_poll_vote(uuid, boolean),
  public.resolve_poll(uuid),
  public.delete_poll(uuid),
  public.polls_after_resolve(),
  public.close_due_polls(timestamptz)
from public, anon, authenticated;
grant execute on function
  public.create_poll(uuid, uuid, uuid, uuid, text, text[], timestamptz),
  public.add_poll_option(uuid, text),
  public.set_poll_vote(uuid, boolean),
  public.resolve_poll(uuid),
  public.delete_poll(uuid)
to authenticated;
