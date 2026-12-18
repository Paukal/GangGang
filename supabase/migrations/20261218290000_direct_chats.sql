-- Private 1-to-1 chats with disappearing messages (2026-12-18).
--
-- A private chat is a chat_channels row with kind 'direct' and exactly two members
-- (chat_channel_members.is_member), so photos, reactions, typing, "seen by", online dots
-- and pushes work as in channels. Unlike private channels, admins can't see them, and
-- nobody can change them. Every message is deleted 24 hours after it's sent
-- (expire_direct_messages, every 5 min); its photo files go to storage_cleanup, which
-- dispatch-push empties. No polls in private chats.

alter table public.chat_channels drop constraint chat_channels_kind_check;
alter table public.chat_channels add constraint chat_channels_kind_check
  check (kind in ('public', 'announcements', 'direct'));
-- The two members' ids, sorted, so a pair has one chat per club.
alter table public.chat_channels add column direct_key text;
alter table public.chat_channels add constraint chat_channels_direct_key_unique unique (club_id, direct_key);
alter table public.chat_channels add constraint chat_channels_direct_key_check
  check ((kind = 'direct') = (direct_key is not null));

-- Opens (creating if needed) your private chat with another member.
create function public.open_direct_chat(p_club_id uuid, p_user_id uuid)
returns public.chat_channels
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_key     text;
  v_channel public.chat_channels;
begin
  if not exists (select 1 from public.club_members
                 where club_id = p_club_id and user_id = v_uid and status = 'active') then
    raise exception 'Only active club members can start private chats' using errcode = '42501';
  end if;
  if p_user_id is null or p_user_id = v_uid or not exists (
       select 1 from public.club_members
        where club_id = p_club_id and user_id = p_user_id and status in ('active', 'paused')) then
    raise exception 'Pick another member of the club' using errcode = 'P0001';
  end if;
  v_key := least(v_uid::text, p_user_id::text) || ':' || greatest(v_uid::text, p_user_id::text);

  select * into v_channel from public.chat_channels where club_id = p_club_id and direct_key = v_key;
  if v_channel.id is null then
    insert into public.chat_channels (club_id, slug, name, description, kind, position, created_by,
                                      visibility, direct_key)
    values (p_club_id, 'dm-' || substr(md5(v_key || random()::text), 1, 16), 'Private chat',
            'Messages vanish after 24 h', 'direct', 1000, v_uid, 'members', v_key)
    on conflict (club_id, direct_key) do nothing
    returning * into v_channel;
    if v_channel.id is null then  -- the other person opened it at the same moment
      select * into v_channel from public.chat_channels where club_id = p_club_id and direct_key = v_key;
    end if;
  end if;
  insert into public.chat_channel_members (channel_id, user_id, is_member)
  values (v_channel.id, v_uid, true), (v_channel.id, p_user_id, true)
  on conflict (channel_id, user_id) do update set is_member = true;
  return v_channel;
end;
$$;

-- Deletes private chat messages older than 24 hours (reactions and queued pushes cascade).
create function public.expire_direct_messages(p_now timestamptz default now())
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count int;
begin
  with gone as (
    delete from public.chat_messages m
     using public.chat_channels c
     where c.id = m.channel_id and c.kind = 'direct'
       and m.created_at < p_now - interval '24 hours'
    returning m.photos
  ), files as (
    insert into public.storage_cleanup (bucket, name)
    select 'chat-photos', p ->> 'path'
      from gone, jsonb_array_elements(gone.photos) p
     where p ->> 'path' is not null
    on conflict do nothing
    returning 1
  )
  select (select count(*) from gone)::int into v_count;
  if exists (select 1 from public.storage_cleanup) then
    perform public.kick_push_dispatch();
  end if;
  return v_count;
end;
$$;

select cron.schedule('ganggang-expire-direct-messages', '*/5 * * * *', 'select public.expire_direct_messages()');

-- -----------------------------------------------------------------------------
-- Existing functions (bodies unchanged except for the noted lines).
-- -----------------------------------------------------------------------------
-- can_see_channel: admins see every channel except private chats.
CREATE OR REPLACE FUNCTION public.can_see_channel(p_channel_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1
    from public.chat_channels c
    join public.club_members me
      on me.club_id = c.club_id and me.user_id = (select auth.uid()) and me.status in ('active', 'paused')
    where c.id = p_channel_id
      and (c.visibility = 'everyone'
           or (me.role = 'admin' and c.kind <> 'direct')
           or exists (select 1 from public.chat_channel_members cm
                      where cm.channel_id = c.id and cm.user_id = me.user_id and cm.is_member))
  );
$function$;

-- can_manage_channel: private chats can't be changed.
CREATE OR REPLACE FUNCTION public.can_manage_channel(p_channel_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1
    from public.chat_channels c
    join public.club_members me
      on me.club_id = c.club_id and me.user_id = (select auth.uid()) and me.status = 'active'
    where c.id = p_channel_id
      and c.kind <> 'direct'
      and (me.role = 'admin' or c.created_by = me.user_id)
  );
$function$;

-- chat_channels_protect: private chats are always members-only and never expire as a whole.
CREATE OR REPLACE FUNCTION public.chat_channels_protect()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if new.kind = 'direct' then
    new.visibility := 'members';
    new.expires_at := null;
  elsif public.channel_is_protected(new.slug) or new.kind = 'announcements' then
    new.visibility := 'everyone';
    new.expires_at := null;
  end if;
  return new;
end;
$function$;

-- create_poll: no polls in private chats (everything there disappears after 24 h).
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
    if v_channel.kind = 'direct' then
      raise exception 'Polls aren''t available in private chats' using errcode = 'P0001';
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

-- chat_enqueue_push: private chat pushes are titled with just the sender.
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
         case when v_channel.kind = 'direct' then v_sender else v_sender || ' in ' || v_channel.name end, left(public.message_preview(new), 200), '/chat/' || v_channel.slug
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

-- chat_overview: private chats carry the other person.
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
           case when c.kind = 'direct' then
             (select o.user_id from public.chat_channel_members o
               where o.channel_id = c.id and o.is_member and o.user_id <> me.user_id limit 1)
           end as peer_id,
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

revoke execute on function
  public.open_direct_chat(uuid, uuid),
  public.expire_direct_messages(timestamptz)
from public, anon, authenticated;
grant execute on function public.open_direct_chat(uuid, uuid) to authenticated;
