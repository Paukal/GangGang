-- Clearer notification texts (2026-12-19): say who did what.
--   Chat push titles: "Tomas wrote you" (private) / "Tomas wrote in General".
--   Message reactions: "Tomas reacted 😂 to your message (in General)", body = the message.
--   Organizer takeover names who took over; new/cancelled events name the organizer/canceller.
-- Function bodies are otherwise unchanged.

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
         case when v_channel.kind = 'direct' then v_sender || ' wrote you'
              else v_sender || ' wrote in ' || v_channel.name end,
         left(public.message_preview(new), 200), '/chat/' || v_channel.slug
  from public.club_members m
  where m.club_id = new.club_id and m.status = 'active'
    and m.user_id = any (public.channel_audience(new.channel_id))
    and m.user_id is distinct from new.sender_id
    and not (m.user_id = any (new.mentions))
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
        coalesce(public.member_short_name(v_uid), 'Someone') || ' reacted ' || v_emoji || ' to your message'
          || case when v_channel.kind = 'direct' then '' else ' in ' || v_channel.name end,
        left(public.message_preview(v_msg), 120),
        '/chat/' || v_channel.slug,
        'reaction:' || v_msg.id || ':' || v_uid);
    end if;
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION public.take_over_organizer(p_week_id uuid)
 RETURNS organizer_assignments
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid      uuid := (select auth.uid());
  v_previous uuid;
  v_week     public.weeks;
  v_result   public.organizer_assignments;
begin
  select * into v_week from public.weeks where id = p_week_id;
  if v_week.id is null or not exists (
       select 1 from public.club_members
       where club_id = v_week.club_id and user_id = v_uid and status = 'active') then
    raise exception 'Only active members can take over' using errcode = '42501';
  end if;

  select user_id into v_previous from public.organizer_assignments where week_id = p_week_id for update;
  update public.organizer_assignments
     set user_id = v_uid, source = 'swap', status = 'assigned', assigned_by = v_uid, note = null
   where week_id = p_week_id and status = 'replacement_requested' and user_id <> v_uid
     and now() < v_week.closes_at
  returning * into v_result;
  if v_result.id is null then
    raise exception 'No replacement is needed for this week' using errcode = 'P0001';
  end if;

  perform public.enqueue_notifications(
    v_week.club_id, array[v_previous], 'organizer_replacement', 'Replacement found',
    coalesce(public.member_short_name(v_uid), 'Someone') || ' took over organizing the week of ' || to_char(v_week.week_start, 'DD Mon') || '.',
    '/rotation', 'organizer_replaced:' || v_week.week_start || ':' || v_uid);
  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION public.create_event(p_club_id uuid, p_request_id uuid, p_category event_category, p_title text, p_description text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_location text, p_external_url text, p_host_id uuid)
 RETURNS events
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid   uuid := (select auth.uid());
  v_event public.events;
begin
  -- Idempotent retry: same request id → same event.
  select * into v_event from public.events where request_id = p_request_id;
  if v_event.id is not null then
    if v_event.created_by is distinct from v_uid then
      raise exception 'Duplicate request' using errcode = '42501';
    end if;
    return v_event;
  end if;

  if p_category = 'monthly_table' then
    raise exception 'Monthly Table events are no longer available' using errcode = 'P0001';
  end if;
  if not public.can_create_event(p_club_id, p_category, p_starts_at) then
    raise exception 'Only admins, or this week''s organizer, can create this event' using errcode = '42501';
  end if;
  if p_starts_at < now() - interval '1 hour' then
    raise exception 'The event can''t start in the past' using errcode = 'P0001';
  end if;

  insert into public.events (club_id, request_id, week_start, category, title, description,
                             starts_at, ends_at, location, external_url, organizer_id, created_by)
  values (p_club_id, p_request_id, public.club_week_start(p_club_id, p_starts_at), p_category,
          btrim(p_title), coalesce(btrim(p_description), ''), p_starts_at, p_ends_at,
          coalesce(btrim(p_location), ''), nullif(btrim(p_external_url), ''), v_uid, v_uid)
  returning * into v_event;

  -- The organizer is attending by default.
  insert into public.event_attendance (event_id, user_id, rsvp) values (v_event.id, v_uid, 'attending');

  perform public.enqueue_notifications(
    p_club_id, public.event_audience(v_event), 'event_created',
    'New event: ' || v_event.title,
    public.format_event_when(v_event) || '. '
      || coalesce(public.member_short_name(v_uid) || ' is organizing. ', '')
      || 'Let everyone know if you''re coming.',
    '/events/' || v_event.id, 'event_created:' || v_event.id);
  return v_event;
end;
$function$;

CREATE OR REPLACE FUNCTION public.cancel_event(p_event_id uuid, p_reason text DEFAULT NULL::text)
 RETURNS events
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_event public.events;
begin
  select * into v_event from public.events where id = p_event_id for update;
  if v_event.id is null or not public.can_manage_event(v_event) then
    raise exception 'You can''t cancel this event' using errcode = '42501';
  end if;
  if v_event.status = 'cancelled' then
    return v_event;
  end if;

  update public.events
     set status = 'cancelled', cancelled_at = now(), cancel_reason = nullif(btrim(p_reason), '')
   where id = p_event_id
  returning * into v_event;

  perform public.enqueue_notifications(
    v_event.club_id, public.event_audience(v_event), 'event_cancelled',
    'Cancelled: ' || v_event.title,
    coalesce(public.member_short_name((select auth.uid())) || ' cancelled it. ', '')
      || public.format_event_when(v_event) || coalesce('. ' || v_event.cancel_reason, '') || '.',
    '/events/' || v_event.id, 'event_cancelled:' || v_event.id);
  return v_event;
end;
$function$;

-- create or replace keeps each function's existing privileges (see the allow-list test).
