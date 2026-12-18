-- =============================================================================
-- GangGang — Phase 4: chat, notification preferences, Web Push outbox.
--
-- Chat: channels, messages (soft delete), read states, per-user mute.
-- System posts come from triggers/scheduler. Push: notifications and chat
-- messages enqueue rows in notification_deliveries (an outbox); a trigger and a
-- cron sweep call the dispatch-push Edge Function via pg_net, which encrypts and
-- sends. Preferences, mutes, throttling and dedupe live here (testable SQL).
-- Messages are not end-to-end encrypted.
-- =============================================================================

create extension if not exists pg_net with schema extensions;

-- ---------------------------------------------------------------------------
-- Chat tables
-- ---------------------------------------------------------------------------
create table public.chat_channels (
  id           uuid primary key default gen_random_uuid(),
  club_id      uuid not null references public.clubs (id) on delete cascade,
  slug         text not null check (slug ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  name         text not null check (char_length(btrim(name)) between 1 and 60),
  description  text not null default '' check (char_length(description) <= 200),
  -- 'announcements': only admins post; each post notifies everyone.
  kind         text not null default 'public' check (kind in ('public', 'announcements')),
  position     int not null default 100,
  is_archived  boolean not null default false,
  created_by   uuid references public.profiles (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (club_id, slug)
);
create trigger chat_channels_updated_at before update on public.chat_channels
  for each row execute function public.set_updated_at();

create table public.chat_messages (
  id          uuid primary key default gen_random_uuid(),
  channel_id  uuid not null references public.chat_channels (id) on delete cascade,
  club_id     uuid not null references public.clubs (id) on delete cascade,
  -- NULL for system messages.
  sender_id   uuid references public.profiles (id) on delete set null,
  kind        text not null default 'user' check (kind in ('user', 'system')),
  body        text not null check (char_length(body) <= 4000),
  -- System messages: { "url": "/events/…" } etc.
  payload     jsonb not null default '{}',
  -- Client-generated id: a retried send creates one message.
  client_id   uuid unique,
  edited_at   timestamptz,
  deleted_at  timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index chat_messages_channel_created_idx on public.chat_messages (channel_id, created_at desc, id desc);
create index chat_messages_club_created_idx on public.chat_messages (club_id, created_at desc);
create index chat_messages_sender_idx on public.chat_messages (sender_id);
create trigger chat_messages_updated_at before update on public.chat_messages
  for each row execute function public.set_updated_at();

-- Per-user channel settings (mute). Also the place for private-channel membership later.
create table public.chat_channel_members (
  channel_id  uuid not null references public.chat_channels (id) on delete cascade,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  muted       boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (channel_id, user_id)
);
create index chat_channel_members_user_idx on public.chat_channel_members (user_id);
create trigger chat_channel_members_updated_at before update on public.chat_channel_members
  for each row execute function public.set_updated_at();

create table public.chat_read_states (
  channel_id    uuid not null references public.chat_channels (id) on delete cascade,
  user_id       uuid not null references public.profiles (id) on delete cascade,
  last_read_at  timestamptz not null default now(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  primary key (channel_id, user_id)
);
create index chat_read_states_user_idx on public.chat_read_states (user_id);
create trigger chat_read_states_updated_at before update on public.chat_read_states
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Default channels for every club (new and existing).
-- ---------------------------------------------------------------------------
create function public.ensure_default_channels(p_club_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.chat_channels (club_id, slug, name, description, kind, position) values
    (p_club_id, 'general', 'General', 'Anything and everything', 'public', 10),
    (p_club_id, 'weekly', 'Weekly gatherings', 'Planning this week''s get-together', 'public', 20),
    (p_club_id, 'monthly-table', 'Monthly Table', 'Topics and plans for Monthly Table', 'public', 30),
    (p_club_id, 'trips', 'Trips and activities', 'Trips, hikes and other plans', 'public', 40),
    (p_club_id, 'announcements', 'Announcements', 'Club news from the admins', 'announcements', 50)
  on conflict (club_id, slug) do nothing;
$$;

create function public.clubs_default_channels()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.ensure_default_channels(new.id);
  return new;
end;
$$;
create trigger clubs_default_channels after insert on public.clubs
  for each row execute function public.clubs_default_channels();

select public.ensure_default_channels(id) from public.clubs;

-- ---------------------------------------------------------------------------
-- Chat helpers & RPCs
-- ---------------------------------------------------------------------------
create function public.post_system_message(p_club_id uuid, p_slug text, p_body text, p_payload jsonb default '{}')
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.chat_messages (channel_id, club_id, kind, body, payload)
  select c.id, c.club_id, 'system', left(p_body, 4000), coalesce(p_payload, '{}')
  from public.chat_channels c
  where c.club_id = p_club_id and c.slug = p_slug and not c.is_archived;
$$;

create function public.send_message(p_channel_id uuid, p_body text, p_client_id uuid default null)
returns public.chat_messages
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_channel public.chat_channels;
  v_msg     public.chat_messages;
  v_name    text;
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
  if v_channel.id is null or not public.is_club_member(v_channel.club_id) then
    raise exception 'Channel not found' using errcode = '42501';
  end if;
  if v_channel.is_archived then
    raise exception 'This channel is archived' using errcode = 'P0001';
  end if;
  if v_channel.kind = 'announcements' and not public.is_club_admin(v_channel.club_id) then
    raise exception 'Only admins can post announcements' using errcode = '42501';
  end if;
  if char_length(btrim(coalesce(p_body, ''))) = 0 then
    raise exception 'Message is empty' using errcode = 'P0001';
  end if;

  insert into public.chat_messages (channel_id, club_id, sender_id, body, client_id)
  values (p_channel_id, v_channel.club_id, v_uid, btrim(p_body), p_client_id)
  returning * into v_msg;

  -- Sending marks the channel read for the sender.
  insert into public.chat_read_states (channel_id, user_id, last_read_at)
  values (p_channel_id, v_uid, v_msg.created_at)
  on conflict (channel_id, user_id) do update
    set last_read_at = greatest(public.chat_read_states.last_read_at, excluded.last_read_at);

  if v_channel.kind = 'announcements' then
    select coalesce(nullif(btrim(first_name), ''), 'An admin') into v_name from public.profiles where id = v_uid;
    perform public.enqueue_notifications(
      v_channel.club_id, array_remove(public.active_member_ids(v_channel.club_id), v_uid), 'announcement',
      'Announcement from ' || v_name, left(v_msg.body, 500),
      '/chat/' || v_channel.slug, 'announcement:' || v_msg.id);
  end if;
  return v_msg;
end;
$$;

create function public.edit_message(p_message_id uuid, p_body text)
returns public.chat_messages
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_msg public.chat_messages;
begin
  if char_length(btrim(coalesce(p_body, ''))) = 0 then
    raise exception 'Message is empty' using errcode = 'P0001';
  end if;
  update public.chat_messages
     set body = btrim(p_body), edited_at = now()
   where id = p_message_id and sender_id = (select auth.uid()) and kind = 'user' and deleted_at is null
     and public.is_club_member(club_id)
  returning * into v_msg;
  if v_msg.id is null then
    raise exception 'You can only edit your own messages' using errcode = '42501';
  end if;
  return v_msg;
end;
$$;

-- Soft delete: the text is removed, a "message deleted" placeholder stays.
create function public.delete_message(p_message_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.chat_messages m
     set body = '', payload = '{}', deleted_at = now()
   where m.id = p_message_id and m.deleted_at is null
     and public.is_club_member(m.club_id)
     and coalesce(m.sender_id = (select auth.uid()) or public.is_club_admin(m.club_id), false);
  if not found then
    raise exception 'You can''t delete this message' using errcode = '42501';
  end if;
end;
$$;

create function public.mark_channel_read(p_channel_id uuid, p_at timestamptz default now())
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.chat_channels c
                 where c.id = p_channel_id and public.is_club_member(c.club_id)) then
    raise exception 'Channel not found' using errcode = '42501';
  end if;
  insert into public.chat_read_states (channel_id, user_id, last_read_at)
  values (p_channel_id, (select auth.uid()), least(coalesce(p_at, now()), now()))
  on conflict (channel_id, user_id) do update
    set last_read_at = greatest(public.chat_read_states.last_read_at, excluded.last_read_at);
end;
$$;

create function public.set_channel_muted(p_channel_id uuid, p_muted boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.chat_channels c
                 where c.id = p_channel_id and public.is_club_member(c.club_id)) then
    raise exception 'Channel not found' using errcode = '42501';
  end if;
  insert into public.chat_channel_members (channel_id, user_id, muted)
  values (p_channel_id, (select auth.uid()), coalesce(p_muted, false))
  on conflict (channel_id, user_id) do update set muted = excluded.muted;
end;
$$;

-- Admin channel management.
create function public.create_channel(p_club_id uuid, p_name text, p_description text default '')
returns public.chat_channels
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_slug text;
  v_channel public.chat_channels;
begin
  if not public.is_club_admin(p_club_id) then
    raise exception 'Administrator role required' using errcode = '42501';
  end if;
  v_slug := left(trim(both '-' from regexp_replace(lower(btrim(p_name)), '[^a-z0-9]+', '-', 'g')), 32);
  if v_slug = '' then
    v_slug := 'channel';
  end if;
  if exists (select 1 from public.chat_channels where club_id = p_club_id and slug = v_slug) then
    v_slug := left(v_slug, 32) || '-' || substr(md5(random()::text), 1, 4);
  end if;
  insert into public.chat_channels (club_id, slug, name, description, kind, position, created_by)
  values (p_club_id, v_slug, btrim(p_name), coalesce(btrim(p_description), ''), 'public', 100, (select auth.uid()))
  returning * into v_channel;
  return v_channel;
end;
$$;

create function public.update_channel(p_channel_id uuid, p_name text, p_description text, p_archived boolean)
returns public.chat_channels
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_channel public.chat_channels;
begin
  select * into v_channel from public.chat_channels where id = p_channel_id;
  if v_channel.id is null or not public.is_club_admin(v_channel.club_id) then
    raise exception 'Administrator role required' using errcode = '42501';
  end if;
  if coalesce(p_archived, false) and v_channel.slug in ('general', 'announcements') then
    raise exception 'The % channel can''t be archived', v_channel.name using errcode = 'P0001';
  end if;
  update public.chat_channels
     set name = btrim(p_name), description = coalesce(btrim(p_description), ''), is_archived = coalesce(p_archived, false)
   where id = p_channel_id
  returning * into v_channel;
  return v_channel;
end;
$$;

-- Channel list with unread counts and the last message, for the caller.
create function public.chat_overview(p_club_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(row_to_json(x)::jsonb order by x.position, x.name), '[]')
  from (
    select c.id, c.slug, c.name, c.description, c.kind, c.position, c.is_archived,
           coalesce(cm.muted, false) as muted,
           (select count(*)::int from public.chat_messages m
             where m.channel_id = c.id and m.deleted_at is null
               and m.sender_id is distinct from (select auth.uid())
               and m.created_at > coalesce(rs.last_read_at, me.created_at)) as unread,
           (select jsonb_build_object('body', left(m.body, 140), 'kind', m.kind, 'created_at', m.created_at,
                                      'deleted', m.deleted_at is not null,
                                      'sender_first_name', p.first_name)
              from public.chat_messages m left join public.profiles p on p.id = m.sender_id
             where m.channel_id = c.id order by m.created_at desc limit 1) as last_message
    from public.chat_channels c
    join public.club_members me
      on me.club_id = c.club_id and me.user_id = (select auth.uid()) and me.status in ('active', 'paused')
    left join public.chat_channel_members cm on cm.channel_id = c.id and cm.user_id = me.user_id
    left join public.chat_read_states rs on rs.channel_id = c.id and rs.user_id = me.user_id
    where c.club_id = p_club_id
  ) x;
$$;

-- ---------------------------------------------------------------------------
-- System posts
-- ---------------------------------------------------------------------------
create function public.event_channel_slug(p_category public.event_category)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_category
    when 'weekly' then 'weekly'
    when 'monthly_table' then 'monthly-table'
    when 'trip' then 'trips'
    else 'general' end;
$$;

create function public.events_chat_posts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payload jsonb := jsonb_build_object('url', '/events/' || new.id, 'event_id', new.id);
begin
  if tg_op = 'INSERT' then
    perform public.post_system_message(new.club_id, public.event_channel_slug(new.category),
      case when new.category = 'monthly_table' then 'Monthly Table planned: ' else 'New event: ' end
        || new.title || ' · ' || public.format_event_when(new), v_payload);
  elsif new.status = 'cancelled' and old.status <> 'cancelled' then
    perform public.post_system_message(new.club_id, public.event_channel_slug(new.category),
      'Cancelled: ' || new.title || coalesce(' (' || new.cancel_reason || ')', ''), v_payload);
  elsif new.status = 'scheduled'
        and (new.starts_at is distinct from old.starts_at or new.location is distinct from old.location) then
    perform public.post_system_message(new.club_id, public.event_channel_slug(new.category),
      'Changed: ' || new.title || ' is now ' || public.format_event_when(new), v_payload);
  end if;
  return new;
end;
$$;
create trigger events_chat_posts after insert or update of status, starts_at, location on public.events
  for each row execute function public.events_chat_posts();

create function public.organizer_chat_posts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_week public.weeks;
  v_name text;
  v_tz   text;
begin
  select * into v_week from public.weeks where id = new.week_id;
  select timezone into v_tz from public.clubs where id = v_week.club_id;
  select coalesce(nullif(btrim(first_name || ' ' || last_name), ''), email) into v_name
  from public.profiles where id = new.user_id;

  if tg_op = 'INSERT' then
    perform public.post_system_message(v_week.club_id, 'weekly',
      'Week of ' || to_char(v_week.week_start, 'FMDD Mon') || ': ' || v_name
        || ' is organizing. Share your availability by '
        || to_char(v_week.deadline_at at time zone v_tz, 'Dy HH24:MI') || '.',
      jsonb_build_object('url', '/availability'));
  elsif new.user_id is distinct from old.user_id then
    perform public.post_system_message(v_week.club_id, 'weekly',
      v_name || ' is now organizing the week of ' || to_char(v_week.week_start, 'FMDD Mon') || '.',
      jsonb_build_object('url', '/rotation'));
  elsif new.status = 'replacement_requested' and old.status is distinct from 'replacement_requested' then
    perform public.post_system_message(v_week.club_id, 'weekly',
      v_name || ' needs someone to take over organizing the week of '
        || to_char(v_week.week_start, 'FMDD Mon') || '.',
      jsonb_build_object('url', '/rotation'));
  end if;
  return new;
end;
$$;
create trigger organizer_chat_posts after insert or update of user_id, status on public.organizer_assignments
  for each row execute function public.organizer_chat_posts();

-- Scheduler: deadline post at the last reminder before the deadline.
create function public.run_chat_jobs(p_club_id uuid, p_now timestamptz)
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
  v_last    jsonb;
  v_summary jsonb;
begin
  select c.timezone, s.schedule into v_tz, v_sched
  from public.clubs c join public.club_settings s on s.club_id = c.id where c.id = p_club_id;
  v_ws := public.club_week_start(p_club_id, p_now);
  select * into v_week from public.weeks where club_id = p_club_id and week_start = v_ws;
  v_last := v_sched -> 'availability_reminders' -> (jsonb_array_length(coalesce(v_sched -> 'availability_reminders', '[]')) - 1);
  if v_week.id is null or v_last is null then
    return '[]';
  end if;
  if p_now >= public.schedule_ts(v_tz, v_ws, v_last) and p_now < v_week.deadline_at
     and public.claim_job(p_club_id, 'chat_deadline_post', v_ws::text) then
    v_summary := public.compute_week_summary(v_week.id);
    perform public.post_system_message(p_club_id, 'weekly',
      'Availability closes ' || to_char(v_week.deadline_at at time zone v_tz, 'Dy HH24:MI') || '. '
        || (v_summary ->> 'submitted_count') || ' of ' || (v_summary ->> 'member_count') || ' have answered.',
      jsonb_build_object('url', '/availability'));
    return '["chat_deadline_post"]';
  end if;
  return '[]';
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
                                                       'chat', public.run_chat_jobs(v_club, p_now)));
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
-- Notification preferences
-- ---------------------------------------------------------------------------
create table public.notification_preferences (
  user_id     uuid not null references public.profiles (id) on delete cascade,
  category    text not null check (category in (
                'availability_open', 'availability_reminder', 'organizer_assigned',
                'organizer_summary', 'organizer_replacement', 'event_created', 'event_updated',
                'event_cancelled', 'event_reminder', 'monthly_table_reminder', 'chat_message',
                'announcement')),
  in_app      boolean not null default true,
  push        boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (user_id, category)
);
create trigger notification_preferences_updated_at before update on public.notification_preferences
  for each row execute function public.set_updated_at();

create function public.set_notification_preference(p_category text, p_in_app boolean, p_push boolean)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.notification_preferences (user_id, category, in_app, push)
  values ((select auth.uid()), p_category, coalesce(p_in_app, true), coalesce(p_push, true))
  on conflict (user_id, category) do update set in_app = excluded.in_app, push = excluded.push;
$$;

-- In-app off: stored already read (still pushed if push is on). Both off: not stored.
create function public.notifications_apply_preferences()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pref public.notification_preferences;
begin
  select * into v_pref from public.notification_preferences where user_id = new.user_id and category = new.category;
  if v_pref.user_id is not null then
    if not v_pref.in_app and not v_pref.push then
      return null;
    end if;
    if not v_pref.in_app then
      new.read_at := coalesce(new.read_at, now());
    end if;
  end if;
  return new;
end;
$$;
create trigger notifications_apply_preferences before insert on public.notifications
  for each row execute function public.notifications_apply_preferences();

-- ---------------------------------------------------------------------------
-- Push subscriptions
-- ---------------------------------------------------------------------------
create table public.push_subscriptions (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references public.profiles (id) on delete cascade,
  endpoint         text not null unique check (endpoint like 'https://%' and char_length(endpoint) <= 1000),
  p256dh           text not null check (char_length(p256dh) <= 200),
  auth             text not null check (char_length(auth) <= 100),
  user_agent       text check (user_agent is null or char_length(user_agent) <= 300),
  last_success_at  timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index push_subscriptions_user_idx on public.push_subscriptions (user_id);
create trigger push_subscriptions_updated_at before update on public.push_subscriptions
  for each row execute function public.set_updated_at();

-- A browser's endpoint belongs to whoever signed in on it last.
create function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_user_agent text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    raise exception 'Sign in first' using errcode = '42501';
  end if;
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
  values ((select auth.uid()), p_endpoint, p_p256dh, p_auth, left(p_user_agent, 300))
  on conflict (endpoint) do update
    set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
        user_agent = excluded.user_agent;
end;
$$;

create function public.delete_push_subscription(p_endpoint text)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.push_subscriptions where endpoint = p_endpoint and user_id = (select auth.uid());
$$;

-- ---------------------------------------------------------------------------
-- Push outbox (no client access)
-- ---------------------------------------------------------------------------
create table public.notification_deliveries (
  id               uuid primary key default gen_random_uuid(),
  club_id          uuid not null references public.clubs (id) on delete cascade,
  user_id          uuid not null references public.profiles (id) on delete cascade,
  notification_id  uuid references public.notifications (id) on delete cascade,
  chat_message_id  uuid references public.chat_messages (id) on delete cascade,
  -- Web Push "Topic": a newer push with the same key replaces an undelivered older one.
  collapse_key     text,
  title            text not null,
  body             text not null default '',
  url              text,
  status           text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed', 'skipped')),
  attempts         int not null default 0,
  next_attempt_at  timestamptz not null default now(),
  last_error       text,
  sent_at          timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (notification_id, user_id),
  unique (chat_message_id, user_id),
  check (num_nonnulls(notification_id, chat_message_id) = 1)
);
create index notification_deliveries_due_idx on public.notification_deliveries (next_attempt_at)
  where status in ('pending', 'sending');
create index notification_deliveries_user_collapse_idx on public.notification_deliveries (user_id, collapse_key, created_at desc);
create trigger notification_deliveries_updated_at before update on public.notification_deliveries
  for each row execute function public.set_updated_at();

create function public.wants_push(p_user_id uuid, p_category text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.push_subscriptions s where s.user_id = p_user_id)
     and coalesce((select push from public.notification_preferences
                   where user_id = p_user_id and category = p_category), true);
$$;

create function public.notifications_enqueue_push()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.wants_push(new.user_id, new.category) then
    insert into public.notification_deliveries (club_id, user_id, notification_id, collapse_key, title, body, url)
    values (new.club_id, new.user_id, new.id, new.category, new.title, new.body, new.url)
    on conflict do nothing;
  end if;
  return new;
end;
$$;
create trigger notifications_enqueue_push after insert on public.notifications
  for each row execute function public.notifications_enqueue_push();

-- Chat pushes: active members, not the sender, channel not muted, not actively
-- reading it, at most one push per channel per 3 minutes. System posts and
-- announcements are covered by in-app notifications instead.
create function public.chat_enqueue_push()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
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
  select coalesce(nullif(btrim(first_name), ''), 'Someone') into v_sender from public.profiles where id = new.sender_id;

  insert into public.notification_deliveries (club_id, user_id, chat_message_id, collapse_key, title, body, url)
  select new.club_id, m.user_id, new.id, 'chat:' || replace(new.channel_id::text, '-', ''),
         v_sender || ' in ' || v_channel.name, left(new.body, 200), '/chat/' || v_channel.slug
  from public.club_members m
  where m.club_id = new.club_id and m.status = 'active'
    and m.user_id is distinct from new.sender_id
    and public.wants_push(m.user_id, 'chat_message')
    and not exists (select 1 from public.chat_channel_members cm
                    where cm.channel_id = new.channel_id and cm.user_id = m.user_id and cm.muted)
    and not exists (select 1 from public.chat_read_states rs
                    where rs.channel_id = new.channel_id and rs.user_id = m.user_id
                      and rs.last_read_at >= now() - interval '2 minutes')
    and not exists (select 1 from public.notification_deliveries d
                    where d.user_id = m.user_id
                      and d.collapse_key = 'chat:' || replace(new.channel_id::text, '-', '')
                      and d.created_at >= now() - interval '3 minutes')
  on conflict do nothing;
  return new;
end;
$$;
create trigger chat_enqueue_push after insert on public.chat_messages
  for each row execute function public.chat_enqueue_push();

-- ---------------------------------------------------------------------------
-- Dispatch: pg_net → Edge Function. Needs two Vault secrets:
--   project_url           e.g. https://<ref>.supabase.co   (set once per project)
--   push_dispatch_secret  shared with the function via claim/complete (created here)
-- Missing project_url → nothing is called (pushes wait in the outbox).
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'push_dispatch_secret') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'push_dispatch_secret',
                                'Authenticates the dispatch-push Edge Function to the push outbox');
  end if;
end;
$$;

create function public.kick_push_dispatch()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url    text;
  v_secret text;
begin
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'project_url';
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'push_dispatch_secret';
  if v_url is null or v_secret is null then
    return;
  end if;
  perform net.http_post(
    url := rtrim(v_url, '/') || '/functions/v1/dispatch-push',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-dispatch-secret', v_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 10000);
exception when others then
  -- Never block the transaction that queued the push; the cron sweep retries.
  raise warning 'kick_push_dispatch failed: %', sqlerrm;
end;
$$;

create function public.notification_deliveries_kick()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.kick_push_dispatch();
  return null;
end;
$$;
create trigger notification_deliveries_kick after insert on public.notification_deliveries
  for each statement execute function public.notification_deliveries_kick();

-- Cron sweep: retries due deliveries and prunes old ones.
create function public.push_sweep()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.notification_deliveries where created_at < now() - interval '30 days';
  if exists (select 1 from public.notification_deliveries
             where status in ('pending', 'sending') and next_attempt_at <= now()) then
    perform public.kick_push_dispatch();
  end if;
end;
$$;
select cron.schedule('ganggang-push-sweep', '* * * * *', 'select public.push_sweep()');

create function public.check_dispatch_secret(p_secret text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_secret is null or p_secret is distinct from
     (select decrypted_secret from vault.decrypted_secrets where name = 'push_dispatch_secret') then
    raise exception 'Invalid dispatch secret' using errcode = '42501';
  end if;
end;
$$;

-- Leases up to p_limit due deliveries (5 minutes) and returns them with the
-- recipients' subscriptions. Users without subscriptions are skipped.
create function public.claim_push_deliveries(p_secret text, p_limit int default 100)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  perform public.check_dispatch_secret(p_secret);

  update public.notification_deliveries d
     set status = 'skipped', last_error = 'no subscriptions'
   where d.status in ('pending', 'sending') and d.next_attempt_at <= now()
     and not exists (select 1 from public.push_subscriptions s where s.user_id = d.user_id);

  select coalesce(array_agg(id), '{}') into v_ids from (
    select id from public.notification_deliveries
     where status in ('pending', 'sending') and next_attempt_at <= now()
     order by created_at
     limit least(greatest(coalesce(p_limit, 100), 1), 500)
     for update skip locked) x;

  update public.notification_deliveries
     set status = 'sending', attempts = attempts + 1, next_attempt_at = now() + interval '5 minutes'
   where id = any (v_ids);

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', d.id, 'title', d.title, 'body', d.body, 'url', d.url, 'collapse_key', d.collapse_key,
      'subscriptions', (select coalesce(jsonb_agg(jsonb_build_object(
                           'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)), '[]')
                        from public.push_subscriptions s where s.user_id = d.user_id)))
    from public.notification_deliveries d where d.id = any (v_ids)), '[]');
end;
$$;

-- p_results: [{ "id", "sent": [endpoints], "gone": [endpoints], "error": text|null }]
create function public.complete_push_deliveries(p_secret text, p_results jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r jsonb;
begin
  perform public.check_dispatch_secret(p_secret);
  for r in select * from jsonb_array_elements(coalesce(p_results, '[]')) loop
    delete from public.push_subscriptions
     where endpoint in (select jsonb_array_elements_text(coalesce(r -> 'gone', '[]')));
    update public.push_subscriptions set last_success_at = now()
     where endpoint in (select jsonb_array_elements_text(coalesce(r -> 'sent', '[]')));

    update public.notification_deliveries d set
      status = case
        when jsonb_array_length(coalesce(r -> 'sent', '[]')) > 0 then 'sent'
        when not exists (select 1 from public.push_subscriptions s where s.user_id = d.user_id) then 'skipped'
        when d.attempts >= 5 then 'failed'
        else 'pending' end,
      sent_at = case when jsonb_array_length(coalesce(r -> 'sent', '[]')) > 0 then now() end,
      last_error = left(r ->> 'error', 500),
      -- Backoff for retries: 1, 2, 4, 8 minutes.
      next_attempt_at = now() + make_interval(mins => power(2, greatest(d.attempts - 1, 0))::int)
    where d.id = (r ->> 'id')::uuid and d.status = 'sending';
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Realtime
-- ---------------------------------------------------------------------------
alter publication supabase_realtime add table public.chat_messages, public.chat_channels;

-- ---------------------------------------------------------------------------
-- Grants & RLS
-- ---------------------------------------------------------------------------
revoke all on public.chat_channels, public.chat_messages, public.chat_channel_members, public.chat_read_states,
  public.notification_preferences, public.push_subscriptions, public.notification_deliveries
  from anon, authenticated;
grant select on public.chat_channels, public.chat_messages, public.chat_channel_members, public.chat_read_states,
  public.notification_preferences to authenticated;
grant select (id, user_id, endpoint, user_agent, last_success_at, created_at, updated_at)
  on public.push_subscriptions to authenticated;

alter table public.chat_channels            enable row level security;
alter table public.chat_messages            enable row level security;
alter table public.chat_channel_members     enable row level security;
alter table public.chat_read_states         enable row level security;
alter table public.notification_preferences enable row level security;
alter table public.push_subscriptions       enable row level security;
alter table public.notification_deliveries  enable row level security;

create policy "members read channels" on public.chat_channels
  for select to authenticated using (public.is_club_member(club_id));
create policy "members read messages" on public.chat_messages
  for select to authenticated using (public.is_club_member(club_id));
create policy "own channel settings" on public.chat_channel_members
  for select to authenticated using (user_id = (select auth.uid()));
create policy "own read states" on public.chat_read_states
  for select to authenticated using (user_id = (select auth.uid()));
create policy "own preferences" on public.notification_preferences
  for select to authenticated using (user_id = (select auth.uid()));
create policy "own push subscriptions" on public.push_subscriptions
  for select to authenticated using (user_id = (select auth.uid()));
-- notification_deliveries: no policies, no grants (service role / definer functions only).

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
  public.select_topic(uuid, boolean),
  public.send_message(uuid, text, uuid),
  public.edit_message(uuid, text),
  public.delete_message(uuid),
  public.mark_channel_read(uuid, timestamptz),
  public.set_channel_muted(uuid, boolean),
  public.create_channel(uuid, text, text),
  public.update_channel(uuid, text, text, boolean),
  public.chat_overview(uuid),
  public.set_notification_preference(text, boolean, boolean),
  public.save_push_subscription(text, text, text, text),
  public.delete_push_subscription(text)
to authenticated;
-- The dispatch-push Edge Function (service role) also proves it knows the Vault secret.
grant execute on function
  public.claim_push_deliveries(text, int),
  public.complete_push_deliveries(text, jsonb)
to service_role;
