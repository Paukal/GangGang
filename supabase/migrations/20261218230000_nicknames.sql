-- Nicknames (2026-12-18).
-- Every profile can have an optional nickname. Any fellow club member can set or clear
-- it (including their own) through set_nickname. Wherever a name is shown, the
-- nickname wins: short contexts use nickname or first name, full contexts use nickname
-- or "first last".

alter table public.profiles add column nickname text
  check (nickname is null or char_length(btrim(nickname)) between 1 and 40);

-- -----------------------------------------------------------------------------
-- Name helpers (internal)
-- -----------------------------------------------------------------------------
create function public.member_short_name(p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(nullif(btrim(nickname), ''), nullif(btrim(first_name), ''), split_part(email, '@', 1))
  from public.profiles where id = p_user_id;
$$;

create function public.member_full_name(p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(nullif(btrim(nickname), ''), nullif(btrim(first_name || ' ' || last_name), ''), email)
  from public.profiles where id = p_user_id;
$$;

-- -----------------------------------------------------------------------------
-- RPC: set (or clear, with null/blank) someone's nickname
-- -----------------------------------------------------------------------------
create function public.set_nickname(p_user_id uuid, p_nickname text)
returns public.profiles
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_nick    text := nullif(btrim(coalesce(p_nickname, '')), '');
  v_profile public.profiles;
begin
  -- Yourself, or someone in a club where you're an active or paused member.
  if p_user_id is null
     or not (p_user_id = (select auth.uid()) or coalesce(public.shares_club_with(p_user_id), false)) then
    raise exception 'You can only set nicknames of fellow club members' using errcode = '42501';
  end if;
  if char_length(v_nick) > 40 then
    raise exception 'Nicknames can be at most 40 characters' using errcode = 'P0001';
  end if;
  update public.profiles set nickname = v_nick where id = p_user_id returning * into v_profile;
  if v_profile.id is null then
    raise exception 'Member not found' using errcode = 'P0001';
  end if;
  return v_profile;
end;
$$;

-- -----------------------------------------------------------------------------
-- Existing functions that put names into messages, notifications and pushes.
-- Bodies are unchanged except for the name lookup. Signatures are unchanged, so
-- their grants carry over.
-- -----------------------------------------------------------------------------
-- compute_week_summary: names now prefer the nickname.
CREATE OR REPLACE FUNCTION public.compute_week_summary(p_week_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with w as (
    select * from public.weeks where id = p_week_id
  ),
  roster as (
    select m.user_id, m.status, p.first_name, p.last_name, p.nickname
    from public.club_members m
    join w on w.club_id = m.club_id
    join public.profiles p on p.id = m.user_id
    where m.status in ('active', 'paused')
  ),
  submitted as (
    select distinct a.user_id from public.weekly_availability a where a.week_id = p_week_id
  ),
  days as (
    select d.day,
           count(*) filter (where a.state = 'available')   as available,
           count(*) filter (where a.state = 'maybe')       as maybe,
           count(*) filter (where a.state = 'unavailable') as unavailable
    from generate_series(1, 7) as d(day)
    left join public.weekly_availability a on a.week_id = p_week_id and a.day = d.day
    group by d.day
  ),
  best as (
    select max(available) as top from days
  ),
  moods as (
    select score from public.weekly_moods where week_id = p_week_id
  )
  select jsonb_build_object(
    'week_id', p_week_id,
    'member_count', (select count(*) from roster),
    'submitted_count', (select count(*) from submitted s join roster r using (user_id)),
    'days', (select jsonb_agg(jsonb_build_object(
                'day', day, 'available', available, 'maybe', maybe, 'unavailable', unavailable
              ) order by day) from days),
    'top_days', coalesce((
        select jsonb_agg(day order by maybe desc, day)
        from days, best where best.top > 0 and days.available = best.top
      ), '[]'::jsonb),
    'missing', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'user_id', r.user_id, 'first_name', r.first_name, 'last_name', r.last_name, 'nickname', r.nickname
               ) order by coalesce(nullif(btrim(r.nickname), ''), r.first_name), r.last_name)
        from roster r
        where r.status = 'active' and r.user_id not in (select user_id from submitted)
      ), '[]'::jsonb),
    'mood', jsonb_build_object(
        'count', (select count(*) from moods),
        'average', (select round(avg(score)::numeric, 1) from moods),
        'distribution', (select jsonb_object_agg(s, (select count(*) from moods where score = s))
                         from generate_series(1, 5) s)
      )
  )
  from w;
$function$;

-- request_organizer_replacement: names now prefer the nickname.
CREATE OR REPLACE FUNCTION public.request_organizer_replacement(p_week_id uuid, p_note text DEFAULT NULL::text)
 RETURNS organizer_assignments
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid    uuid := (select auth.uid());
  v_week   public.weeks;
  v_result public.organizer_assignments;
  v_name   text;
begin
  select w.* into v_week from public.weeks w where w.id = p_week_id;
  update public.organizer_assignments
     set status = 'replacement_requested', note = nullif(btrim(p_note), '')
   where week_id = p_week_id and user_id = v_uid and status = 'assigned'
     and now() < v_week.closes_at
  returning * into v_result;
  if v_result.id is null then
    raise exception 'You are not the organizer of this week' using errcode = 'P0001';
  end if;

  v_name := public.member_full_name(v_uid);
  perform public.enqueue_notifications(
    v_week.club_id, array_remove(public.active_member_ids(v_week.club_id), v_uid), 'organizer_replacement',
    'Organizer needed', coalesce(nullif(v_name, ''), 'This week''s organizer') || ' can''t organize the week of '
      || to_char(v_week.week_start, 'DD Mon') || '. Can you take over?',
    '/rotation', 'organizer_replacement:' || v_week.week_start || ':' || v_uid);
  return v_result;
end;
$function$;

-- get_invitation: names now prefer the nickname.
CREATE OR REPLACE FUNCTION public.get_invitation(p_token text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(
    (select jsonb_build_object(
        'club_name', c.name,
        'inviter_first_name', coalesce(nullif(btrim(p.nickname), ''), p.first_name),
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
$function$;

-- send_message: names now prefer the nickname.
CREATE OR REPLACE FUNCTION public.send_message(p_channel_id uuid, p_body text, p_client_id uuid DEFAULT NULL::uuid)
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
    v_name := coalesce(public.member_short_name(v_uid), 'An admin');
    perform public.enqueue_notifications(
      v_channel.club_id, array_remove(public.active_member_ids(v_channel.club_id), v_uid), 'announcement',
      'Announcement from ' || v_name, left(v_msg.body, 500),
      '/chat/' || v_channel.slug, 'announcement:' || v_msg.id);
  end if;
  return v_msg;
end;
$function$;

-- chat_overview: names now prefer the nickname.
CREATE OR REPLACE FUNCTION public.chat_overview(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
                                      'sender_first_name', coalesce(nullif(btrim(p.nickname), ''), p.first_name))
              from public.chat_messages m left join public.profiles p on p.id = m.sender_id
             where m.channel_id = c.id order by m.created_at desc limit 1) as last_message
    from public.chat_channels c
    join public.club_members me
      on me.club_id = c.club_id and me.user_id = (select auth.uid()) and me.status in ('active', 'paused')
    left join public.chat_channel_members cm on cm.channel_id = c.id and cm.user_id = me.user_id
    left join public.chat_read_states rs on rs.channel_id = c.id and rs.user_id = me.user_id
    where c.club_id = p_club_id
  ) x;
$function$;

-- organizer_chat_posts: names now prefer the nickname.
CREATE OR REPLACE FUNCTION public.organizer_chat_posts()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_week public.weeks;
  v_name text;
  v_tz   text;
begin
  select * into v_week from public.weeks where id = new.week_id;
  select timezone into v_tz from public.clubs where id = v_week.club_id;
  v_name := public.member_full_name(new.user_id);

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
$function$;

-- chat_enqueue_push: names now prefer the nickname.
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
$function$;

-- create_poll: names now prefer the nickname.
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

  v_name := coalesce(public.member_short_name(v_uid), 'A member');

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
$function$;

-- -----------------------------------------------------------------------------
-- Function privileges
-- -----------------------------------------------------------------------------
revoke execute on function
  public.member_short_name(uuid),
  public.member_full_name(uuid),
  public.set_nickname(uuid, text)
from public, anon, authenticated;
grant execute on function public.set_nickname(uuid, text) to authenticated;
