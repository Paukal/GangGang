-- Self-destructing messages: pick a timer when sending (1 min, 5 min, 1 hour, 24 hours);
-- the message is deleted for everyone when it runs out (cron, every minute). Notifications and
-- chat previews say "⏱ Self-destructing message" instead of the text. They can't be pinned.

alter table public.chat_messages add column expires_at timestamptz;
grant select (expires_at) on public.chat_messages to authenticated;
create index chat_messages_expires_idx on public.chat_messages (expires_at) where expires_at is not null;

drop function public.send_message(uuid, text, uuid, jsonb, uuid[], boolean, uuid);

create function public.send_message(p_channel_id uuid, p_body text, p_client_id uuid default null,
  p_photos jsonb default '[]', p_mentions uuid[] default '{}', p_forwarded boolean default false,
  p_reply_to uuid default null, p_expires_in integer default null)
returns public.chat_messages
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_channel public.chat_channels;
  v_reply_author uuid;
  v_msg     public.chat_messages;
  v_name    text;
  v_photos  jsonb := '[]';
  v_photo   jsonb;
  v_prefix  text;
  v_mentions uuid[] := '{}';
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
      raise exception 'Up to 2 photos or videos per message' using errcode = 'P0001';
    end if;
    if (select count(*) from jsonb_array_elements(p_photos) e where e ->> 'kind' = 'video') > 1 then
      raise exception 'One video per message' using errcode = 'P0001';
    end if;
    if p_photos @> '[{"kind":"audio"}]' and jsonb_array_length(p_photos) > 1 then
      raise exception 'A voice message goes on its own' using errcode = 'P0001';
    end if;
    v_prefix := v_channel.club_id || '/' || v_channel.id || '/' || v_uid || '/';
    for v_photo in select value from jsonb_array_elements(p_photos) loop
      if jsonb_typeof(v_photo) <> 'object'
         or coalesce(v_photo ->> 'path', '') !~ ('^' || v_prefix || '[A-Za-z0-9_-]+\.'
              || case v_photo ->> 'kind' when 'video' then '(mp4|webm)' when 'audio' then '(m4a|mp4|webm|ogg)'
                                         else '(webp|jpg|jpeg|png)' end || '$')
         or not exists (select 1 from storage.objects o
                        where o.bucket_id = 'chat-photos' and o.name = v_photo ->> 'path') then
        raise exception 'Photo not found' using errcode = 'P0001';
      end if;
      if v_photo ->> 'kind' = 'video' then
        -- Short clips only; the preview frame is a small inline JPEG/WebP (no extra file).
        if coalesce(v_photo ->> 'duration', '') !~ '^[0-9]+(\.[0-9]+)?$'
           or (v_photo ->> 'duration')::numeric > 6
           or coalesce(v_photo ->> 'poster', '') !~ '^data:image/(jpeg|webp);base64,[A-Za-z0-9+/]+=*$'
           or char_length(v_photo ->> 'poster') > 40000 then
          raise exception 'Videos can be up to 5 seconds' using errcode = 'P0001';
        end if;
        v_photos := v_photos || jsonb_build_array(jsonb_build_object(
          'kind', 'video',
          'path', v_photo ->> 'path',
          'w', least(greatest(coalesce((v_photo ->> 'w')::int, 1), 1), 10000),
          'h', least(greatest(coalesce((v_photo ->> 'h')::int, 1), 1), 10000),
          'duration', round((v_photo ->> 'duration')::numeric, 1),
          'poster', v_photo ->> 'poster'));
      elsif v_photo ->> 'kind' = 'audio' then
        -- Voice message: up to 2 minutes; `peaks` is a small waveform (one digit 0-9 per bar).
        if coalesce(v_photo ->> 'duration', '') !~ '^[0-9]+(\.[0-9]+)?$'
           or (v_photo ->> 'duration')::numeric > 125
           or coalesce(v_photo ->> 'peaks', '') !~ '^[0-9]{0,64}$' then
          raise exception 'Voice messages can be up to 2 minutes' using errcode = 'P0001';
        end if;
        v_photos := v_photos || jsonb_build_array(jsonb_build_object(
          'kind', 'audio',
          'path', v_photo ->> 'path',
          'duration', round((v_photo ->> 'duration')::numeric, 1),
          'peaks', coalesce(v_photo ->> 'peaks', '')));
      else
        v_photos := v_photos || jsonb_build_array(jsonb_build_object(
          'path', v_photo ->> 'path',
          'w', least(greatest(coalesce((v_photo ->> 'w')::int, 1), 1), 10000),
          'h', least(greatest(coalesce((v_photo ->> 'h')::int, 1), 1), 10000)));
      end if;
    end loop;
  end if;

  if char_length(btrim(coalesce(p_body, ''))) = 0 and v_photos = '[]'::jsonb then
    raise exception 'Message is empty' using errcode = 'P0001';
  end if;

  -- Self-destructing: gone for everyone after 1 min, 5 min, 1 hour or 24 hours.
  if p_expires_in is not null and p_expires_in not in (60, 300, 3600, 86400) then
    raise exception 'Pick 1 minute, 5 minutes, 1 hour or 24 hours' using errcode = 'P0001';
  end if;

  -- @mentions: people in this channel (not yourself), at most 20; none in private chats.
  if v_channel.kind <> 'direct' and p_mentions is not null then
    v_mentions := array(
      select distinct u from unnest(p_mentions) as u
       where u is distinct from v_uid and u = any (public.channel_audience(v_channel.id))
       limit 20);
  end if;

  -- A reply points at a message in the same chat.
  if p_reply_to is not null then
    select m.sender_id into v_reply_author from public.chat_messages m
    where m.id = p_reply_to and m.channel_id = p_channel_id;
    if not found then
      raise exception 'The message you replied to is gone' using errcode = 'P0001';
    end if;
  end if;

  insert into public.chat_messages (channel_id, club_id, sender_id, body, client_id, photos, mentions, forwarded,
                                    reply_to, expires_at)
  values (p_channel_id, v_channel.club_id, v_uid, btrim(coalesce(p_body, '')), p_client_id, v_photos, v_mentions,
          coalesce(p_forwarded, false), p_reply_to,
          case when p_expires_in is not null then now() + make_interval(secs => p_expires_in) end)
  returning * into v_msg;

  -- Sending marks the channel read for the sender.
  insert into public.chat_read_states (channel_id, user_id, last_read_at)
  values (p_channel_id, v_uid, v_msg.created_at)
  on conflict (channel_id, user_id) do update
    set last_read_at = greatest(public.chat_read_states.last_read_at, excluded.last_read_at),
        marked_unread = false;

  if cardinality(v_mentions) > 0 then
    perform public.enqueue_notifications(
      v_channel.club_id, v_mentions, 'mention',
      coalesce(public.member_short_name(v_uid), 'Someone') || ' mentioned you in ' || v_channel.name,
      left(public.message_preview(v_msg), 500),
      '/chat/' || v_channel.slug, 'mention:' || v_msg.id);
  end if;

  -- The person replied to hears about it like a mention (even in a muted chat); the ordinary
  -- message push skips them (chat_enqueue_push).
  if v_reply_author is not null and v_reply_author <> v_uid and not (v_reply_author = any (v_mentions))
     and v_reply_author = any (public.channel_audience(p_channel_id)) then
    perform public.enqueue_notifications(
      v_channel.club_id, array[v_reply_author], 'mention',
      coalesce(public.member_short_name(v_uid), 'Someone') || ' replied to you'
        || case when v_channel.kind = 'direct' then '' else ' in ' || v_channel.name end,
      left(public.message_preview(v_msg), 500),
      '/chat/' || v_channel.slug, 'reply:' || v_msg.id);
  end if;

  if v_channel.kind = 'announcements' then
    v_name := coalesce(public.member_short_name(v_uid), 'An admin');
    perform public.enqueue_notifications(
      v_channel.club_id,
      array(select u from unnest(public.active_member_ids(v_channel.club_id)) as u
             where u <> v_uid and not (u = any (v_mentions))),
      'announcement',
      'Announcement from ' || v_name, left(public.message_preview(v_msg), 500),
      '/chat/' || v_channel.slug, 'announcement:' || v_msg.id);
  end if;
  return v_msg;
end;
$$;

create or replace function public.message_preview(p_msg public.chat_messages)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    -- Self-destructing: the text doesn't stay in notifications or chat previews.
    when p_msg.expires_at is not null then '⏱ Self-destructing message'
    when p_msg.location is not null and p_msg.live_until is not null then '📍 Live location'
    when p_msg.location is not null then '📍 Location'
    when p_msg.photos @> '[{"kind":"audio"}]' then '🎤 Voice message'
    when p_msg.photos @> '[{"kind":"video"}]' and btrim(p_msg.body) = '' then '🎥 Video'
    when p_msg.photos @> '[{"kind":"video"}]' then '🎥 ' || p_msg.body
    when jsonb_array_length(p_msg.photos) > 0 and btrim(p_msg.body) = '' then
      case when jsonb_array_length(p_msg.photos) > 1 then '📷 2 photos' else '📷 Photo' end
    when jsonb_array_length(p_msg.photos) > 0 then '📷 ' || p_msg.body
    else p_msg.body
  end;
$$;

create function public.expire_timed_messages(p_now timestamptz default now())
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count int;
begin
  with gone as (
    delete from public.chat_messages m
     where m.expires_at is not null and m.expires_at <= p_now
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
  if v_count > 0 and exists (select 1 from public.storage_cleanup) then
    perform public.kick_push_dispatch();
  end if;
  return v_count;
end;
$$;

select cron.schedule('ganggang-expire-timed-messages', '* * * * *', 'select public.expire_timed_messages()');

-- Not pinnable (it would vanish from the top of the chat anyway).
create or replace function public.set_message_pin(p_message_id uuid, p_pinned boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_msg     public.chat_messages;
  v_channel public.chat_channels;
begin
  select * into v_msg from public.chat_messages where id = p_message_id;
  if v_msg.id is null or not coalesce(public.can_see_channel(v_msg.channel_id), false) then
    raise exception 'Message not found' using errcode = 'P0001';
  end if;
  if v_msg.deleted_at is not null or v_msg.kind <> 'user' or v_msg.expires_at is not null then
    raise exception 'This message can''t be pinned' using errcode = 'P0001';
  end if;
  select * into v_channel from public.chat_channels where id = v_msg.channel_id;
  if v_channel.is_archived then
    raise exception 'This channel is archived' using errcode = 'P0001';
  end if;

  if coalesce(p_pinned, false) then
    update public.chat_messages set pinned_at = clock_timestamp(), pinned_by = v_uid
     where id = v_msg.id and pinned_at is null;
    -- At most 5 per chat: the oldest pin drops off.
    update public.chat_messages set pinned_at = null, pinned_by = null
     where id in (select x.id from public.chat_messages x
                   where x.channel_id = v_msg.channel_id and x.pinned_at is not null
                   order by x.pinned_at desc offset 5);
  else
    update public.chat_messages set pinned_at = null, pinned_by = null where id = v_msg.id;
  end if;
end;
$$;

revoke all on function public.send_message(uuid, text, uuid, jsonb, uuid[], boolean, uuid, integer) from public, anon;
revoke all on function public.expire_timed_messages(timestamptz) from public, anon, authenticated;
revoke all on function public.set_message_pin(uuid, boolean) from public, anon;
grant execute on function public.send_message(uuid, text, uuid, jsonb, uuid[], boolean, uuid, integer) to authenticated;
grant execute on function public.set_message_pin(uuid, boolean) to authenticated;
