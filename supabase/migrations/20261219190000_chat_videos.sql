-- Short videos in chat (2026-12-19): clips of up to 5 seconds, next to photos.
--
-- Clips live in the same private chat-photos bucket and the same `photos` list of a message:
-- {kind: 'video', path, w, h, duration, poster}. `poster` is a small inline image (data URL),
-- so there is no second file to clean up. At most 2 items per message, at most 1 video.

-- 1. Storage accepts MP4/WebM clips (the app shrinks them to about 1.5 MB; the 5 MB limit stays).
update storage.buckets
   set allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm']
 where id = 'chat-photos';

-- 2. send_message accepts one video.
create or replace function public.send_message(p_channel_id uuid, p_body text, p_client_id uuid DEFAULT NULL::uuid, p_photos jsonb DEFAULT '[]'::jsonb, p_mentions uuid[] DEFAULT '{}'::uuid[])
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
    v_prefix := v_channel.club_id || '/' || v_channel.id || '/' || v_uid || '/';
    for v_photo in select value from jsonb_array_elements(p_photos) loop
      if jsonb_typeof(v_photo) <> 'object'
         or coalesce(v_photo ->> 'path', '') !~ ('^' || v_prefix || '[A-Za-z0-9_-]+\.'
              || case when v_photo ->> 'kind' = 'video' then '(mp4|webm)' else '(webp|jpg|jpeg|png)' end || '$')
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

  -- @mentions: people in this channel (not yourself), at most 20; none in private chats.
  if v_channel.kind <> 'direct' and p_mentions is not null then
    v_mentions := array(
      select distinct u from unnest(p_mentions) as u
       where u is distinct from v_uid and u = any (public.channel_audience(v_channel.id))
       limit 20);
  end if;

  insert into public.chat_messages (channel_id, club_id, sender_id, body, client_id, photos, mentions)
  values (p_channel_id, v_channel.club_id, v_uid, btrim(coalesce(p_body, '')), p_client_id, v_photos, v_mentions)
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
$function$
;

-- 3. "🎥 Video" in pushes and previews.
create or replace function public.message_preview(p_msg public.chat_messages)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_msg.photos @> '[{"kind":"video"}]' and btrim(p_msg.body) = '' then '🎥 Video'
    when p_msg.photos @> '[{"kind":"video"}]' then '🎥 ' || p_msg.body
    when jsonb_array_length(p_msg.photos) > 0 and btrim(p_msg.body) = '' then
      case when jsonb_array_length(p_msg.photos) > 1 then '📷 2 photos' else '📷 Photo' end
    when jsonb_array_length(p_msg.photos) > 0 then '📷 ' || p_msg.body
    else p_msg.body
  end;
$$;

-- 4. Chat list: the last message says whether it's a photo or a video.
create or replace function public.chat_overview(p_club_id uuid)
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
               and m.created_at > coalesce(rs.last_read_at, me.created_at))
             + case when coalesce(rs.marked_unread, false) and not exists (
                      select 1 from public.chat_messages m
                       where m.channel_id = c.id and m.deleted_at is null
                         and m.sender_id is distinct from (select auth.uid())
                         and m.created_at > coalesce(rs.last_read_at, me.created_at))
                    then 1 else 0 end as unread,
           (select jsonb_build_object('body', left(m.body, 140), 'kind', m.kind, 'created_at', m.created_at,
                                      'deleted', m.deleted_at is not null, 'sender_id', m.sender_id,
                                      'media', case when m.photos @> '[{"kind":"video"}]' then 'video'
                                                    when jsonb_array_length(m.photos) > 0 then 'photo' end,
                                      'sender_first_name', coalesce(nullif(btrim(p.nickname), ''), p.first_name),
                                      -- People who have read up to this message (not you, not its author).
                                      'seen_by', coalesce((
                                        select jsonb_agg(r.user_id order by r.last_read_at desc)
                                          from public.chat_read_states r
                                          join public.club_members rm
                                            on rm.club_id = c.club_id and rm.user_id = r.user_id
                                           and rm.status in ('active', 'paused')
                                         where r.channel_id = c.id and r.last_read_at >= m.created_at
                                           and r.user_id <> me.user_id
                                           and r.user_id is distinct from m.sender_id
                                           and (c.visibility = 'everyone' or exists (
                                                 select 1 from public.chat_channel_members x
                                                  where x.channel_id = c.id and x.user_id = r.user_id and x.is_member))
                                      ), '[]'::jsonb))
              from public.chat_messages m left join public.profiles p on p.id = m.sender_id
             where m.channel_id = c.id order by m.created_at desc limit 1) as last_message,
           -- Private chats: the latest reaction, so the list can say "Reacted 😂 to your message".
           case when c.kind = 'direct' then
             (select jsonb_build_object('emoji', r.emoji, 'user_id', r.user_id, 'at', r.updated_at,
                                        'on_mine', m.sender_id = me.user_id,
                                        'own_message', m.sender_id = r.user_id)
                from public.chat_reactions r
                join public.chat_messages m on m.id = r.message_id and m.deleted_at is null
               where r.channel_id = c.id and r.emoji is not null
               order by r.updated_at desc limit 1)
           end as last_reaction
    from public.chat_channels c
    join public.club_members me
      on me.club_id = c.club_id and me.user_id = (select auth.uid()) and me.status in ('active', 'paused')
    left join public.chat_channel_members cm on cm.channel_id = c.id and cm.user_id = me.user_id
    left join public.chat_read_states rs on rs.channel_id = c.id and rs.user_id = me.user_id
    where c.club_id = p_club_id and public.can_see_channel(c.id)
  ) x;
$function$
;

-- 5. Privileges.
revoke execute on function public.send_message(uuid, text, uuid, jsonb, uuid[]) from public, anon;
grant execute on function public.send_message(uuid, text, uuid, jsonb, uuid[]) to authenticated;
revoke execute on function public.chat_overview(uuid) from public, anon;
grant execute on function public.chat_overview(uuid) to authenticated;
