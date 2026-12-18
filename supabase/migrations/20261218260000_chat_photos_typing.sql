-- Chat photos and typing indicator (2026-12-18).
--
-- Photos: up to 2 per message, stored in the private "chat-photos" bucket at
--   {club_id}/{channel_id}/{user_id}/{file}. Club members can read; you can only upload
--   into your own folder. The client shrinks photos before upload (about 1600 px).
--   The message keeps [{path, w, h}] in chat_messages.photos; text becomes an optional
--   caption. Everything is kept (no expiry); storage use is watched by the admin.
-- Typing: Realtime Broadcast on private topics "typing:{channel_id}", limited to club
--   members by policies on realtime.messages. Nothing is stored.

-- -----------------------------------------------------------------------------
-- Messages: photos column
-- -----------------------------------------------------------------------------
alter table public.chat_messages add column photos jsonb not null default '[]'
  check (jsonb_typeof(photos) = 'array' and jsonb_array_length(photos) <= 2);

-- -----------------------------------------------------------------------------
-- Storage bucket and policies
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('chat-photos', 'chat-photos', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

-- Read: members of the club in the first folder. Write/delete: also your own folder.
create function public.can_access_chat_photo(p_name text, p_write boolean)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_parts text[] := storage.foldername(p_name);
  v_club  uuid;
begin
  if coalesce(array_length(v_parts, 1), 0) < 3
     or v_parts[1] !~ '^[0-9a-f-]{36}$' then
    return false;
  end if;
  v_club := v_parts[1]::uuid;
  if not coalesce(public.is_club_member(v_club), false) then
    return false;
  end if;
  if p_write then
    return v_parts[3] = (select auth.uid())::text
       and exists (select 1 from public.chat_channels c
                   where c.club_id = v_club and c.id::text = v_parts[2] and not c.is_archived);
  end if;
  return true;
end;
$$;

create policy "chat photos: members read" on storage.objects
  for select to authenticated
  using (bucket_id = 'chat-photos' and public.can_access_chat_photo(name, false));
create policy "chat photos: upload into own folder" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'chat-photos' and public.can_access_chat_photo(name, true));
create policy "chat photos: delete own" on storage.objects
  for delete to authenticated
  using (bucket_id = 'chat-photos' and (storage.foldername(name))[3] = (select auth.uid())::text);

-- -----------------------------------------------------------------------------
-- send_message: optional photos (text optional when there are photos)
-- -----------------------------------------------------------------------------
drop function public.send_message(uuid, text, uuid);

create function public.send_message(
  p_channel_id uuid,
  p_body       text,
  p_client_id  uuid default null,
  p_photos     jsonb default '[]'
)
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
  if v_channel.id is null or not public.is_club_member(v_channel.club_id) then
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
$$;

-- "📷 Photo", "📷 caption" or the text: for pushes and previews.
create function public.message_preview(p_msg public.chat_messages)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when jsonb_array_length(p_msg.photos) > 0 and btrim(p_msg.body) = '' then
      case when jsonb_array_length(p_msg.photos) > 1 then '📷 2 photos' else '📷 Photo' end
    when jsonb_array_length(p_msg.photos) > 0 then '📷 ' || p_msg.body
    else p_msg.body
  end;
$$;

-- edit_message: a photo message may have its caption cleared.
create or replace function public.edit_message(p_message_id uuid, p_body text)
returns public.chat_messages
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_msg public.chat_messages;
begin
  update public.chat_messages
     set body = btrim(coalesce(p_body, '')), edited_at = now()
   where id = p_message_id and sender_id = (select auth.uid()) and kind = 'user' and deleted_at is null
     and public.is_club_member(club_id)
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
$$;

-- Chat pushes: photo messages say "📷 Photo".
create or replace function public.chat_enqueue_push()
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
  v_sender := coalesce(public.member_short_name(new.sender_id), 'Someone');

  insert into public.notification_deliveries (club_id, user_id, chat_message_id, collapse_key, title, body, url)
  select new.club_id, m.user_id, new.id, 'chat:' || replace(new.channel_id::text, '-', ''),
         v_sender || ' in ' || v_channel.name, left(public.message_preview(new), 200), '/chat/' || v_channel.slug
  from public.club_members m
  where m.club_id = new.club_id and m.status = 'active'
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
$$;

-- -----------------------------------------------------------------------------
-- Typing indicator: private broadcast topics "typing:{channel_id}"
-- -----------------------------------------------------------------------------
create function public.can_use_typing_topic(p_topic text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.chat_channels c
    where p_topic = 'typing:' || c.id::text
      and public.is_club_member(c.club_id)
  );
$$;

create policy "typing: club members receive" on realtime.messages
  for select to authenticated
  using (realtime.messages.extension = 'broadcast' and public.can_use_typing_topic((select realtime.topic())));
create policy "typing: club members send" on realtime.messages
  for insert to authenticated
  with check (realtime.messages.extension = 'broadcast' and public.can_use_typing_topic((select realtime.topic())));

-- -----------------------------------------------------------------------------
-- Function privileges
-- -----------------------------------------------------------------------------
revoke execute on function
  public.send_message(uuid, text, uuid, jsonb),
  public.message_preview(public.chat_messages),
  public.can_access_chat_photo(text, boolean),
  public.can_use_typing_topic(text)
from public, anon, authenticated;
grant execute on function
  public.send_message(uuid, text, uuid, jsonb),
  public.can_access_chat_photo(text, boolean),
  public.can_use_typing_topic(text)
to authenticated;
