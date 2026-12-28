-- A legacy location share stays live only while the sender can still post to its chat.
create or replace function public.update_live_location(
  p_message_id uuid, p_lat double precision, p_lng double precision,
  p_accuracy double precision default null
)
returns public.chat_messages
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_channel public.chat_channels;
  v_member public.club_members;
  v_msg public.chat_messages;
begin
  select c.* into v_channel
    from public.chat_channels c
    join public.chat_messages m on m.channel_id = c.id
   where m.id = p_message_id and m.sender_id = v_uid and m.live_until > clock_timestamp()
     and m.deleted_at is null
   for share of c;
  if not found or v_channel.is_archived
     or v_channel.expires_at <= clock_timestamp() then
    raise exception 'This live location has ended' using errcode = 'P0001';
  end if;

  select * into v_member from public.club_members
   where club_id = v_channel.club_id and user_id = v_uid and status in ('active', 'paused')
   for share;
  if not found or (v_channel.kind = 'announcements'
                    and (v_member.role <> 'admin' or v_member.status <> 'active')) then
    raise exception 'This live location has ended' using errcode = 'P0001';
  end if;
  if v_channel.visibility <> 'everyone' or v_channel.kind = 'direct' then
    perform 1 from public.chat_channel_members
     where channel_id = v_channel.id and user_id = v_uid and is_member
     for share;
    if not found then
      raise exception 'This live location has ended' using errcode = 'P0001';
    end if;
  end if;

  update public.chat_messages
     set location = public.location_value(p_lat, p_lng, p_accuracy)
   where id = p_message_id and sender_id = v_uid and live_until > clock_timestamp()
     and deleted_at is null and (expires_at is null or expires_at > clock_timestamp())
  returning * into v_msg;
  if not found then
    raise exception 'This live location has ended' using errcode = 'P0001';
  end if;
  return v_msg;
end;
$$;

-- An attachment can appear in more than one legacy message. Serialize new
-- references and cleanup for that path so a dispatcher cannot remove a live file.
create index chat_messages_legacy_photo_refs_idx
  on public.chat_messages using gin (photos jsonb_path_ops)
  where deleted_at is null and photos <> '[]'::jsonb;

create function chat_private.lock_legacy_attachment(p_name text)
returns void language sql set search_path = ''
as $$
  select pg_advisory_xact_lock(hashtextextended('legacy chat attachment:' || p_name, 0));
$$;

create function chat_private.guard_legacy_cleanup()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  perform chat_private.lock_legacy_attachment(new.name);
  if exists (
    select 1 from public.chat_messages m
     where m.deleted_at is null and m.photos <> '[]'
       and m.photos @> jsonb_build_array(jsonb_build_object('path', new.name))
  ) then
    return null;
  end if;
  return new;
end;
$$;
create trigger storage_cleanup_guard_chat_photos before insert on public.storage_cleanup
  for each row when (new.bucket = 'chat-photos')
  execute function chat_private.guard_legacy_cleanup();

create function chat_private.scrub_chat_message()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_path text;
begin
  if new.deleted_at is not null then
    new.body := '';
    new.payload := '{}';
    new.photos := '[]';
    new.location := null;
    new.live_until := null;
    new.sealed_live_until := null;
    new.mentions := '{}';
    new.pinned_at := null;
    new.pinned_by := null;
    new.emoji_size := null;
    return new;
  end if;
  if new.photos = '[]' then return new; end if;
  if tg_op = 'UPDATE' and new.photos = old.photos then return new; end if;
  for v_path in
    select distinct file->>'path' from jsonb_array_elements(new.photos) file
     where file->>'path' is not null order by 1
  loop
    perform chat_private.lock_legacy_attachment(v_path);
    if not exists (
      select 1 from storage.objects where bucket_id = 'chat-photos' and name = v_path
    ) or exists (
      select 1 from public.storage_cleanup where bucket = 'chat-photos' and name = v_path
    ) then
      raise exception 'Photo not found' using errcode = 'P0001';
    end if;
  end loop;
  return new;
end;
$$;
create trigger chat_messages_scrub_legacy_attachment before insert or update of deleted_at, photos
  on public.chat_messages for each row execute function chat_private.scrub_chat_message();

create function chat_private.queue_soft_deleted_legacy_files()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.storage_cleanup (bucket, name)
    select 'chat-photos', file->>'path' from jsonb_array_elements(old.photos) file
     where file->>'path' is not null order by file->>'path'
    on conflict do nothing;
  if found then perform public.kick_push_dispatch(); end if;
  return null;
end;
$$;
create trigger chat_messages_queue_soft_deleted_legacy_files
  after update of deleted_at, photos on public.chat_messages
  for each row when (new.deleted_at is not null and old.photos <> '[]')
  execute function chat_private.queue_soft_deleted_legacy_files();

-- Covers all hard deletion paths, including operations that collect files
-- before deleting rows and old cron jobs that still collect them afterward.
create or replace function chat_private.queue_deleted_files()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.storage_cleanup (bucket, name)
    select 'chat-sealed', file.value
      from deleted_messages m
      cross join lateral jsonb_array_elements_text(m.payload->'paths') file
     where m.payload ? 'sealed'
    union all
    select 'chat-photos', file->>'path' from deleted_messages m
      cross join lateral jsonb_array_elements(m.photos) file
     where file->>'path' is not null
    order by 1, 2
    on conflict do nothing;
  if found then perform public.kick_push_dispatch(); end if;
  return null;
end;
$$;

-- Repairs stubs deleted before this migration, queuing their discarded files.
update public.chat_messages set photos = '[]'
 where deleted_at is not null and (body <> '' or payload <> '{}' or photos <> '[]'
       or location is not null or live_until is not null or sealed_live_until is not null
       or mentions <> '{}' or pinned_at is not null or emoji_size is not null);

create or replace function public.can_access_chat_photo(p_name text, p_write boolean)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare
  v_parts text[] := storage.foldername(p_name);
  v_channel public.chat_channels;
begin
  if coalesce(array_length(v_parts, 1), 0) < 3 then return false; end if;
  if p_write then
    select * into v_channel from public.chat_channels c
      where c.id::text = v_parts[2] and c.club_id::text = v_parts[1] for share;
  else
    select * into v_channel from public.chat_channels c
      where c.id::text = v_parts[2] and c.club_id::text = v_parts[1];
  end if;
  if v_channel.id is null or not coalesce(public.can_see_channel(v_channel.id), false)
     or v_channel.expires_at <= statement_timestamp() then return false; end if;
  if p_write then
    return v_parts[3] = auth.uid()::text and not v_channel.is_archived and not v_channel.sealed_only;
  end if;
  -- A legacy file can be referenced by multiple posts. A second ordinary
  -- reference cannot grant access to a locked gamble on the same path.
  if exists (
    select 1 from public.chat_messages m join public.chat_gambles g on g.message_id = m.id
     where m.channel_id = v_channel.id and m.photos <> '[]'
       and m.photos @> jsonb_build_array(jsonb_build_object('path', p_name))
       and (not exists (select 1 from chat_private.recipients(v_channel.id) where user_id = auth.uid())
            or not chat_private.can_open_gamble(m.id, m.sender_id, g.created_by))
  ) then return false; end if;
  return exists (
    select 1 from public.chat_messages m
     where m.channel_id = v_channel.id and m.deleted_at is null and m.photos <> '[]'
       and (m.expires_at is null or m.expires_at > statement_timestamp())
       and (v_channel.kind <> 'direct' or m.created_at > statement_timestamp() - interval '24 hours')
       and m.photos @> jsonb_build_array(jsonb_build_object('path', p_name))
       and (not m.view_once or m.sender_id = auth.uid() or exists (
         select 1 from public.chat_hidden_views v where v.message_id = m.id
           and v.user_id = auth.uid() and v.opened_at > statement_timestamp() - interval '2 minutes'
       ))
  );
end;
$$;

-- Server-side cleanup owns file deletion, including messages removed by admins.
drop policy "chat photos: delete own" on storage.objects;

-- Private chat text must not be copied into an inbox row that lives longer than
-- the message. Keep the notification link and the device-side sealed preview.
create function chat_private.is_direct_chat_url(p_club uuid, p_url text)
returns boolean language sql stable set search_path = ''
as $$
  select coalesce(p_url ~ '^/chat/dm-[0-9a-f]{16}$', false)
    or exists (
      select 1 from public.chat_channels c
       where c.club_id = p_club and c.kind = 'direct' and p_url = '/chat/' || c.slug
    );
$$;

create function chat_private.scrub_direct_notification()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if chat_private.is_direct_chat_url(new.club_id, new.url) then
    new.body := 'Open the private chat to view the message.';
  end if;
  return new;
end;
$$;
create trigger notifications_scrub_direct before insert on public.notifications
  for each row when (new.category in ('mention', 'reaction', 'chat_message'))
  execute function chat_private.scrub_direct_notification();

-- This also covers grouped pushes containing more than one unread message.
create trigger notification_deliveries_scrub_direct before insert on public.notification_deliveries
  for each row when (new.chat_message_id is not null)
  execute function chat_private.scrub_direct_notification();

update public.notifications
   set body = 'Open the private chat to view the message.'
 where category in ('mention', 'reaction', 'chat_message')
   and chat_private.is_direct_chat_url(club_id, url);

update public.notification_deliveries d
   set body = 'Open the private chat to view the message.'
 where chat_private.is_direct_chat_url(d.club_id, d.url)
   and (d.chat_message_id is not null or exists (
     select 1 from public.notifications n where n.id = d.notification_id
       and n.category in ('mention', 'reaction', 'chat_message')
   ));

create function chat_private.scrub_sent_schedule()
returns trigger language plpgsql set search_path = ''
as $$
begin
  new.body := 'Sent message';
  return new;
end;
$$;
create trigger chat_scheduled_scrub_sent before update of status on public.chat_scheduled_messages
  for each row when (new.status = 'sent' and new.sealed_envelope is null)
  execute function chat_private.scrub_sent_schedule();
update public.chat_scheduled_messages set body = 'Sent message'
 where status = 'sent' and sealed_envelope is null and body <> 'Sent message';

revoke all on function chat_private.lock_legacy_attachment(text),
  chat_private.guard_legacy_cleanup(), chat_private.scrub_chat_message(),
  chat_private.queue_soft_deleted_legacy_files(), chat_private.is_direct_chat_url(uuid, text),
  chat_private.scrub_direct_notification(), chat_private.scrub_sent_schedule()
  from public, anon, authenticated;
