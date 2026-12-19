-- Notification upgrades (2026-12-19):
--   * app-icon badge: every push carries the person's unread count
--   * quiet hours: pushes are held at night and sent as one "While you were asleep" digest
--   * buttons on notifications (Going / Can't go, 👍 / Mark read, Open), run by the
--     push-action Edge Function with one-use-per-purpose tokens
--   * better reminders: "are you coming?" 2 days before (only people who haven't answered),
--     "today" the morning of, "poll closes soon" for people who haven't voted
--   * birthdays and membership anniversaries
--   * daily cleanup of old notifications, deliveries, tokens and orphaned chat photos

-- 1. New categories ----------------------------------------------------------------------

alter table public.notifications drop constraint notifications_category_check;
alter table public.notifications add constraint notifications_category_check check (category = any (array[
  'availability_open', 'availability_reminder', 'organizer_assigned', 'organizer_summary',
  'organizer_replacement', 'event_created', 'event_updated', 'event_cancelled', 'event_reminder',
  'monthly_table_reminder', 'chat_message', 'announcement', 'poll', 'reaction', 'mention', 'photo',
  'poll_reminder', 'celebration']));
alter table public.notification_preferences drop constraint notification_preferences_category_check;
alter table public.notification_preferences add constraint notification_preferences_category_check check (category = any (array[
  'availability_open', 'availability_reminder', 'organizer_assigned', 'organizer_summary',
  'organizer_replacement', 'event_created', 'event_updated', 'event_cancelled', 'event_reminder',
  'monthly_table_reminder', 'chat_message', 'announcement', 'poll', 'reaction', 'mention', 'photo',
  'poll_reminder', 'celebration']));

-- 2. Deliveries: "held" during quiet hours, then "digested" into one summary push ------------

alter table public.notification_deliveries drop constraint notification_deliveries_status_check;
alter table public.notification_deliveries add constraint notification_deliveries_status_check
  check (status = any (array['pending', 'sending', 'sent', 'failed', 'skipped', 'held', 'digested']));
-- A digest belongs to no single notification or message.
alter table public.notification_deliveries drop constraint notification_deliveries_check;
alter table public.notification_deliveries add constraint notification_deliveries_check
  check (num_nonnulls(notification_id, chat_message_id) <= 1);
create index notification_deliveries_held_idx on public.notification_deliveries (user_id)
  where status = 'held';

-- 3. Quiet hours -------------------------------------------------------------------------

create table public.push_settings (
  user_id        uuid primary key references public.profiles (id) on delete cascade,
  quiet_enabled  boolean not null default false,
  quiet_start    time not null default '23:00',
  quiet_end      time not null default '08:00',
  -- @mentions still come through at night.
  quiet_mentions boolean not null default true,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
alter table public.push_settings enable row level security;
create policy push_settings_select on public.push_settings
  for select to authenticated using (user_id = (select auth.uid()));
-- Writes only through set_quiet_hours (no insert/update/delete grants).
create trigger push_settings_updated_at before update on public.push_settings
  for each row execute function public.set_updated_at();
grant select on public.push_settings to authenticated;

create function public.set_quiet_hours(p_enabled boolean, p_start time, p_end time, p_mentions boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null or not exists (select 1 from public.club_members
                                  where user_id = v_uid and status in ('active', 'paused')) then
    raise exception 'Only club members can do this' using errcode = '42501';
  end if;
  if p_start is null or p_end is null or p_start = p_end then
    raise exception 'Pick a different start and end time' using errcode = 'P0001';
  end if;
  insert into public.push_settings (user_id, quiet_enabled, quiet_start, quiet_end, quiet_mentions)
  values (v_uid, coalesce(p_enabled, false), p_start, p_end, coalesce(p_mentions, true))
  on conflict (user_id) do update
    set quiet_enabled = excluded.quiet_enabled, quiet_start = excluded.quiet_start,
        quiet_end = excluded.quiet_end, quiet_mentions = excluded.quiet_mentions;
end;
$$;

-- Is it inside this person's quiet hours (in their club's time zone)? Overnight ranges work.
create function public.in_quiet_hours(p_user_id uuid, p_at timestamptz default now())
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select case when s.quiet_start < s.quiet_end then x.t >= s.quiet_start and x.t < s.quiet_end
                else x.t >= s.quiet_start or x.t < s.quiet_end end
    from public.push_settings s
    cross join lateral (
      select (p_at at time zone coalesce((
                select c.timezone from public.club_members m join public.clubs c on c.id = m.club_id
                 where m.user_id = p_user_id order by m.created_at limit 1), 'Europe/Vilnius'))::time as t
    ) x
    where s.user_id = p_user_id and s.quiet_enabled), false);
$$;

-- New deliveries during quiet hours wait (tests, digests and allowed mentions don't).
create function public.notification_deliveries_quiet()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'pending'
     and coalesce(new.collapse_key, '') not in ('test', 'digest')
     and public.in_quiet_hours(new.user_id)
     and not (new.collapse_key = 'mention'
              and coalesce((select s.quiet_mentions from public.push_settings s
                            where s.user_id = new.user_id), true)) then
    new.status := 'held';
  end if;
  return new;
end;
$$;

create trigger notification_deliveries_quiet before insert on public.notification_deliveries
  for each row execute function public.notification_deliveries_quiet();

-- When quiet hours end: one held push goes out as it was; several become one summary,
-- e.g. "5 messages in General · 2 messages from Tomas · 1 new event".
create function public.release_quiet_pushes()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user     uuid;
  v_club     uuid;
  v_n        int;
  v_parts    text[];
  v_groups   int;
  v_more     int;
  v_notes    int;
  v_title    text;
  v_url      text;
  v_released int := 0;
begin
  for v_user in select distinct d.user_id from public.notification_deliveries d where d.status = 'held' loop
    continue when public.in_quiet_hours(v_user);
    select count(*), min(club_id::text)::uuid into v_n, v_club
      from public.notification_deliveries where user_id = v_user and status = 'held';
    v_released := v_released + 1;
    if v_n = 1 then
      update public.notification_deliveries set status = 'pending', next_attempt_at = now()
       where user_id = v_user and status = 'held';
      continue;
    end if;

    with held as (
      select d.*, c.id as ch_id, c.kind as ch_kind, c.name as ch_name, m.sender_id
      from public.notification_deliveries d
      left join public.chat_messages m on m.id = d.chat_message_id
      left join public.chat_channels c on c.id = m.channel_id
      where d.user_id = v_user and d.status = 'held'
    ), chats as (
      select h.ch_id, count(*) as n, max(h.created_at) as latest, max(h.url) as url,
             case when bool_or(h.ch_kind = 'direct') then
                    count(*) || case when count(*) = 1 then ' message from ' else ' messages from ' end
                    || coalesce(public.member_short_name((array_agg(h.sender_id order by h.created_at desc))[1]), 'someone')
                  else count(*) || case when count(*) = 1 then ' message in ' else ' messages in ' end
                    || max(h.ch_name) end as line
      from held h where h.ch_id is not null group by h.ch_id
    )
    select (select coalesce(array_agg(line order by n desc, latest desc), '{}')
              from (select * from chats order by n desc, latest desc limit 3) top),
           (select count(*) from chats),
           (select max(url) from chats),
           (select count(*) from held where notification_id is not null),
           (select title from held where notification_id is not null order by created_at desc limit 1)
      into v_parts, v_groups, v_url, v_notes, v_title;

    v_more := v_groups - 3;
    if v_more > 0 then
      v_parts := array_append(v_parts, '+' || v_more || case when v_more = 1 then ' more chat' else ' more chats' end);
    end if;
    if v_notes = 1 then
      v_parts := array_append(v_parts, v_title);
    elsif v_notes > 1 then
      v_parts := array_append(v_parts, v_notes || ' notifications');
    end if;
    v_url := case when v_notes > 0 then '/notifications'
                  when v_groups = 1 then coalesce(v_url, '/chat')
                  else '/chat' end;

    update public.notification_deliveries set status = 'digested'
     where user_id = v_user and status = 'held';
    insert into public.notification_deliveries (club_id, user_id, collapse_key, title, body, url)
    values (v_club, v_user, 'digest', 'While you were asleep',
            left(coalesce(array_to_string(v_parts, ' · '), ''), 200), v_url);
  end loop;
  return v_released;
end;
$$;

-- 4. Acting as a member (for badge counts and notification buttons) -----------------------
-- Runs existing member functions (chat_overview, set_rsvp, set_reaction, mark_channel_read)
-- with their own permission checks, as that member. Internal only.

create function public.act_as_user(p_user_id uuid)
returns text[]
language plpgsql
set search_path = ''
as $$
declare
  v_old text[] := array[current_setting('request.jwt.claims', true), current_setting('request.jwt.claim.sub', true)];
begin
  perform set_config('request.jwt.claims',
                     json_build_object('sub', p_user_id, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_user_id::text, true);
  return v_old;
end;
$$;

create function public.stop_acting(p_old text[])
returns void
language plpgsql
set search_path = ''
as $$
begin
  perform set_config('request.jwt.claims', coalesce(p_old[1], ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(p_old[2], ''), true);
end;
$$;

-- App-icon badge: unread notifications + unread chat messages (same rule as the Chat tab:
-- not muted, not archived, private channels only if you're in them).
create function public.badge_count(p_user_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_club  uuid;
  v_notes int;
  v_chat  int;
  v_old   text[];
begin
  select club_id into v_club from public.club_members
   where user_id = p_user_id and status in ('active', 'paused') order by created_at limit 1;
  if v_club is null then
    return 0;
  end if;
  select count(*) into v_notes from public.notifications where user_id = p_user_id and read_at is null;
  v_old := public.act_as_user(p_user_id);
  select coalesce(sum((x ->> 'unread')::int), 0) into v_chat
    from jsonb_array_elements(public.chat_overview(v_club)) x
   where not coalesce((x ->> 'muted')::boolean, false)
     and not coalesce((x ->> 'is_archived')::boolean, false)
     and (x ->> 'visibility' = 'everyone' or coalesce((x ->> 'is_member')::boolean, false));
  perform public.stop_acting(v_old);
  return least(v_notes + v_chat, 999);
end;
$$;

-- 5. Notification buttons ----------------------------------------------------------------

create table public.push_action_tokens (
  token_hash text primary key,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  action     text not null check (action in ('going', 'not_going', 'react', 'read')),
  target_id  uuid not null,
  expires_at timestamptz not null default now() + interval '7 days',
  used_at    timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Only the push sender and the push-action function (service role) use it: no policies, no grants.
alter table public.push_action_tokens enable row level security;
create trigger push_action_tokens_updated_at before update on public.push_action_tokens
  for each row execute function public.set_updated_at();
create index push_action_tokens_expires_idx on public.push_action_tokens (expires_at);

-- A random token for one button of one push; only its hash is stored.
create function public.new_push_action(p_user_id uuid, p_action text, p_target uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token text := encode(extensions.gen_random_bytes(24), 'hex');
begin
  insert into public.push_action_tokens (token_hash, user_id, action, target_id)
  values (encode(extensions.digest(v_token, 'sha256'), 'hex'), p_user_id, p_action, p_target);
  return v_token;
end;
$$;

-- Buttons for one delivery: chat → 👍 / Mark read; events → Going / Can't go;
-- availability → Open. Android shows them; iPhone ignores them.
create function public.push_actions_for(p_delivery public.notification_deliveries)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_msg   public.chat_messages;
  v_note  public.notifications;
  v_event uuid;
begin
  if p_delivery.chat_message_id is not null then
    select * into v_msg from public.chat_messages where id = p_delivery.chat_message_id;
    if v_msg.id is null or v_msg.deleted_at is not null then
      return '[]';
    end if;
    return jsonb_build_array(
      jsonb_build_object('action', 'react', 'title', '👍',
                         'token', public.new_push_action(p_delivery.user_id, 'react', v_msg.id)),
      jsonb_build_object('action', 'read', 'title', 'Mark read',
                         'token', public.new_push_action(p_delivery.user_id, 'read', v_msg.id)));
  end if;
  if p_delivery.notification_id is null then
    return '[]';
  end if;
  select * into v_note from public.notifications where id = p_delivery.notification_id;
  if v_note.category in ('event_created', 'event_updated', 'event_reminder') then
    v_event := (substring(v_note.url from '^/events/([0-9a-f-]{36})$'))::uuid;
    if v_event is not null and exists (select 1 from public.events e
                                        where e.id = v_event and e.status = 'scheduled' and e.starts_at > now()) then
      return jsonb_build_array(
        jsonb_build_object('action', 'going', 'title', 'Going',
                           'token', public.new_push_action(p_delivery.user_id, 'going', v_event)),
        jsonb_build_object('action', 'not_going', 'title', 'Can''t go',
                           'token', public.new_push_action(p_delivery.user_id, 'not_going', v_event)));
    end if;
  elsif v_note.category in ('availability_open', 'availability_reminder') then
    return jsonb_build_array(jsonb_build_object('action', 'open', 'title', 'Open',
                                                'url', coalesce(v_note.url, '/availability')));
  end if;
  return '[]';
end;
$$;

-- Run a button press (called by the push-action Edge Function). Same rules as doing it in
-- the app: it runs the member's own function as that member.
create function public.run_push_action(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_t   public.push_action_tokens;
  v_msg public.chat_messages;
  v_old text[];
begin
  select * into v_t from public.push_action_tokens
   where token_hash = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex')
     and expires_at > now();
  if v_t.token_hash is null then
    raise exception 'This button has expired' using errcode = 'P0001';
  end if;
  v_old := public.act_as_user(v_t.user_id);
  begin
    case v_t.action
      when 'going' then perform public.set_rsvp(v_t.target_id, 'attending');
      when 'not_going' then perform public.set_rsvp(v_t.target_id, 'not_attending');
      when 'react' then perform public.set_reaction(v_t.target_id, '👍');
      when 'read' then
        select * into v_msg from public.chat_messages where id = v_t.target_id;
        if v_msg.id is not null then
          perform public.mark_channel_read(v_msg.channel_id, v_msg.created_at);
        end if;
    end case;
  exception when others then
    perform public.stop_acting(v_old);
    raise;
  end;
  perform public.stop_acting(v_old);
  update public.push_action_tokens set used_at = now() where token_hash = v_t.token_hash;
  return jsonb_build_object('ok', true, 'action', v_t.action);
end;
$$;

-- Claim now also returns each push's buttons and the person's badge count.
create or replace function public.claim_push_deliveries(p_secret text, p_limit integer default 100)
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
      'badge', public.badge_count(d.user_id),
      'actions', public.push_actions_for(d),
      'subscriptions', (select coalesce(jsonb_agg(jsonb_build_object(
                           'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)), '[]')
                        from public.push_subscriptions s where s.user_id = d.user_id)))
    from public.notification_deliveries d where d.id = any (v_ids)), '[]');
end;
$$;

-- 6. Reminders ---------------------------------------------------------------------------

-- Events: "Are you coming?" ~2 days before, only to members who haven't answered, and
-- "Today" on the morning of (09:00, or 2 hours before for early events) to people going or
-- maybe. Replaces the single "Coming up" reminder 24 hours before.
create or replace function public.run_event_jobs(p_club_id uuid, p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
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
    select * into v_asg from public.organizer_assignments where week_id = v_week.id;
    if v_asg.id is not null
       and not exists (select 1 from public.events e
                       where e.club_id = p_club_id and e.week_start = v_ws and e.status = 'scheduled')
       and public.claim_job(p_club_id, 'organizer_event_nudge', v_ws::text) then
      perform public.enqueue_notifications(
        p_club_id, array[v_asg.user_id], 'organizer_summary', 'No meet planned yet',
        'Pick a day from the availability summary and create this week''s meet.',
        '/events/new', 'organizer_event_nudge:' || v_ws);
      v_done := array_append(v_done, 'organizer_event_nudge');
    end if;
  end if;

  return to_jsonb(v_done);
end;
$$;

-- Polls closing within 2 hours (with a deadline set at least 3 hours ahead): remind the
-- people who can vote and haven't. Birthdays and anniversaries at 09:00.
create function public.run_reminder_jobs(p_club_id uuid, p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tz    text;
  v_club  text;
  v_local timestamp;
  v_today date;
  v_poll  public.polls;
  v_slug  text;
  v_users uuid[];
  v_m     record;
  v_name  text;
  v_years int;
  v_done  text[] := '{}';
begin
  select c.timezone, c.name into v_tz, v_club from public.clubs c where c.id = p_club_id;
  v_local := p_now at time zone v_tz;
  v_today := v_local::date;

  for v_poll in
    select * from public.polls p
    where p.club_id = p_club_id and p.resolved_at is null
      and p.closes_at > p_now and p.closes_at <= p_now + interval '2 hours'
      and p.created_at <= p.closes_at - interval '3 hours'
  loop
    v_slug := null;
    if v_poll.channel_id is not null then
      select c.slug into v_slug from public.chat_channels c
       where c.id = v_poll.channel_id and not c.is_archived;
      continue when v_slug is null;
    end if;
    if public.claim_job(p_club_id, 'poll_reminder', v_poll.id::text) then
      select coalesce(array_agg(u), '{}') into v_users
      from unnest(case when v_poll.channel_id is not null
                       then public.channel_audience(v_poll.channel_id)
                       else public.active_member_ids(p_club_id) end) u
      join public.club_members m on m.club_id = p_club_id and m.user_id = u and m.status = 'active'
      where not exists (select 1 from public.poll_votes v where v.poll_id = v_poll.id and v.user_id = u);
      perform public.enqueue_notifications(
        p_club_id, v_users, 'poll_reminder',
        left('Poll closes soon: ' || v_poll.question, 120),
        'Closes at ' || to_char(v_poll.closes_at at time zone v_tz, 'HH24:MI') || '. You haven''t voted yet.',
        case when v_slug is not null then '/chat/' || v_slug else '/events/' || v_poll.event_id end,
        'poll_reminder:' || v_poll.id);
      v_done := array_append(v_done, 'poll_reminder:' || v_poll.id);
    end if;
  end loop;

  -- Birthdays and anniversaries, once a day from 09:00. 29 February counts on 28 February
  -- in other years.
  if v_local::time >= time '09:00' and public.claim_job(p_club_id, 'celebrations', v_today::text) then
    for v_m in
      select m.user_id, p.birthday, m.member_since
      from public.club_members m join public.profiles p on p.id = m.user_id
      where m.club_id = p_club_id and m.status = 'active'
    loop
      v_name := coalesce(public.member_short_name(v_m.user_id), 'A member');
      v_users := array_remove(public.active_member_ids(p_club_id), v_m.user_id);

      if v_m.birthday is not null and public.is_anniversary(v_m.birthday, v_today) then
        perform public.enqueue_notifications(
          p_club_id, v_users, 'celebration', left('🎂 Today is ' || v_name || '''s birthday', 120),
          'Wish them a happy birthday!', '/members/' || v_m.user_id,
          'birthday:' || v_m.user_id || ':' || extract(year from v_today));
        perform public.enqueue_notifications(
          p_club_id, array[v_m.user_id], 'celebration', left('Happy birthday, ' || v_name || '! 🎂', 120),
          'Best wishes from everyone at ' || v_club || '.', '/chat/general',
          'birthday-self:' || v_m.user_id || ':' || extract(year from v_today));
        perform public.post_system_message(p_club_id, 'general',
          '🎂 Today is ' || v_name || '''s birthday! Happy birthday! 🎉',
          jsonb_build_object('celebration', 'birthday', 'user_id', v_m.user_id));
        v_done := array_append(v_done, 'birthday:' || v_m.user_id);
      end if;

      if v_m.member_since is not null and v_m.member_since < v_today
         and public.is_anniversary(v_m.member_since, v_today) then
        v_years := extract(year from age(v_today, v_m.member_since))::int;
        if v_years >= 1 then
          perform public.enqueue_notifications(
            p_club_id, v_users, 'celebration',
            left('🎉 ' || v_name || ' joined ' || v_club || ' ' || v_years
                 || case when v_years = 1 then ' year' else ' years' end || ' ago today', 120),
            'Say congrats!', '/members/' || v_m.user_id,
            'anniversary:' || v_m.user_id || ':' || extract(year from v_today));
          perform public.enqueue_notifications(
            p_club_id, array[v_m.user_id], 'celebration',
            left('Happy ' || v_years || case when v_years = 1 then ' year' else ' years' end
                 || ' in ' || v_club || '! 🎉', 120),
            'Thanks for being part of it.', '/chat/general',
            'anniversary-self:' || v_m.user_id || ':' || extract(year from v_today));
          perform public.post_system_message(p_club_id, 'general',
            '🎉 ' || v_name || ' joined ' || v_club || ' ' || v_years
              || case when v_years = 1 then ' year' else ' years' end || ' ago today!',
            jsonb_build_object('celebration', 'anniversary', 'user_id', v_m.user_id));
          v_done := array_append(v_done, 'anniversary:' || v_m.user_id);
        end if;
      end if;
    end loop;
  end if;

  return to_jsonb(v_done);
end;
$$;

-- Same day and month (29 February → 28 February in non-leap years).
create function public.is_anniversary(p_date date, p_today date)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select (extract(month from p_date) = extract(month from p_today)
          and extract(day from p_date) = extract(day from p_today))
      or (extract(month from p_date) = 2 and extract(day from p_date) = 29
          and extract(month from p_today) = 2 and extract(day from p_today) = 28
          and extract(day from (make_date(extract(year from p_today)::int, 3, 1) - 1)) = 28);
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

-- 7. Push sweep (every minute) also releases quiet-hours pushes ----------------------------

create or replace function public.push_sweep()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.release_quiet_pushes();
  if exists (select 1 from public.notification_deliveries
             where status in ('pending', 'sending') and next_attempt_at <= now()) then
    perform public.kick_push_dispatch();
  end if;
end;
$$;

-- 8. Daily cleanup -----------------------------------------------------------------------

create function public.run_cleanup()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_notes  int;
  v_deliv  int;
  v_tokens int;
  v_photos int;
begin
  delete from public.notifications
   where (read_at is not null and read_at < now() - interval '90 days')
      or created_at < now() - interval '180 days';
  get diagnostics v_notes = row_count;
  delete from public.notification_deliveries
   where created_at < now() - interval '7 days' and status <> 'held';
  get diagnostics v_deliv = row_count;
  delete from public.push_action_tokens where expires_at < now();
  get diagnostics v_tokens = row_count;

  -- Chat photos uploaded more than a day ago that no message uses (the send never finished).
  insert into public.storage_cleanup (bucket, name)
  select o.bucket_id, o.name
    from storage.objects o
   where o.bucket_id = 'chat-photos' and o.created_at < now() - interval '1 day'
     and not exists (select 1 from public.chat_messages m
                      where m.photos @> jsonb_build_array(jsonb_build_object('path', o.name)))
  on conflict (bucket, name) do nothing;
  get diagnostics v_photos = row_count;
  if v_photos > 0 then
    perform public.kick_push_dispatch();
  end if;

  return jsonb_build_object('notifications', v_notes, 'deliveries', v_deliv,
                            'tokens', v_tokens, 'photos', v_photos);
end;
$$;

select cron.schedule('ganggang-cleanup', '30 2 * * *', 'select public.run_cleanup()');

-- Privileges -----------------------------------------------------------------------------

revoke execute on function public.set_quiet_hours(boolean, time, time, boolean) from public, anon, authenticated;
revoke execute on function public.in_quiet_hours(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.notification_deliveries_quiet() from public, anon, authenticated;
revoke execute on function public.release_quiet_pushes() from public, anon, authenticated;
revoke execute on function public.act_as_user(uuid) from public, anon, authenticated;
revoke execute on function public.stop_acting(text[]) from public, anon, authenticated;
revoke execute on function public.badge_count(uuid) from public, anon, authenticated;
revoke execute on function public.new_push_action(uuid, text, uuid) from public, anon, authenticated;
revoke execute on function public.push_actions_for(public.notification_deliveries) from public, anon, authenticated;
revoke execute on function public.run_push_action(text) from public, anon, authenticated;
revoke execute on function public.claim_push_deliveries(text, integer) from public, anon, authenticated;
revoke execute on function public.run_event_jobs(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.run_reminder_jobs(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.is_anniversary(date, date) from public, anon, authenticated;
revoke execute on function public.run_scheduled_jobs(timestamptz) from public, anon, authenticated;
revoke execute on function public.push_sweep() from public, anon, authenticated;
revoke execute on function public.run_cleanup() from public, anon, authenticated;

grant execute on function public.set_quiet_hours(boolean, time, time, boolean) to authenticated;
grant execute on function public.claim_push_deliveries(text, integer) to service_role;
grant execute on function public.run_push_action(text) to service_role;
