-- No notifications about a chat you're looking at: while a chat is on screen the app says so every
-- 20 seconds (chat_viewers, kept out of Realtime). Reactions to your messages, replies, mentions
-- and message pushes skip you while you're in that chat, and resume as soon as you leave it.

create table public.chat_viewers (
  channel_id uuid not null references public.chat_channels (id) on delete cascade,
  user_id    uuid not null references auth.users (id) on delete cascade,
  viewed_at  timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (channel_id, user_id)
);
alter table public.chat_viewers enable row level security;
create trigger chat_viewers_updated_at before update on public.chat_viewers
  for each row execute function public.set_updated_at();
-- Written only through touch_chat_view; you can read your own rows.
create policy chat_viewers_select on public.chat_viewers for select to authenticated
  using (user_id = (select auth.uid()));
create policy chat_viewers_insert on public.chat_viewers for insert to authenticated with check (false);
create policy chat_viewers_update on public.chat_viewers for update to authenticated using (false);
create policy chat_viewers_delete on public.chat_viewers for delete to authenticated using (false);
grant select on public.chat_viewers to authenticated;

-- The app: "I'm looking at this chat" (p_viewing) or "I left it".
create function public.touch_chat_view(p_channel_id uuid, p_viewing boolean default true)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then
    return;
  end if;
  if not coalesce(p_viewing, false) then
    delete from public.chat_viewers where channel_id = p_channel_id and user_id = v_uid;
    return;
  end if;
  if not coalesce(public.can_see_channel(p_channel_id), false) then
    raise exception 'Channel not found' using errcode = '42501';
  end if;
  insert into public.chat_viewers (channel_id, user_id) values (p_channel_id, v_uid)
  on conflict (channel_id, user_id) do update set viewed_at = now();
end;
$$;

create function public.is_viewing_chat(p_channel_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.chat_viewers v
                  where v.channel_id = p_channel_id and v.user_id = p_user_id
                    and v.viewed_at >= now() - interval '45 seconds');
$$;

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
  if v_emoji is not null and not coalesce(public.is_reaction_emoji(v_emoji), false) then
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
       and not public.is_viewing_chat(v_msg.channel_id, v_msg.sender_id)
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

CREATE OR REPLACE FUNCTION public.send_message(p_channel_id uuid, p_body text, p_client_id uuid DEFAULT NULL::uuid, p_photos jsonb DEFAULT '[]'::jsonb, p_mentions uuid[] DEFAULT '{}'::uuid[], p_forwarded boolean DEFAULT false, p_reply_to uuid DEFAULT NULL::uuid, p_expires_in integer DEFAULT NULL::integer)
 RETURNS chat_messages
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
      v_channel.club_id,
      array(select u from unnest(v_mentions) u where not public.is_viewing_chat(p_channel_id, u)),
      'mention',
      coalesce(public.member_short_name(v_uid), 'Someone') || ' mentioned you in ' || v_channel.name,
      left(public.message_preview(v_msg), 500),
      '/chat/' || v_channel.slug, 'mention:' || v_msg.id);
  end if;

  -- The person replied to hears about it like a mention (even in a muted chat); the ordinary
  -- message push skips them (chat_enqueue_push).
  if v_reply_author is not null and v_reply_author <> v_uid and not (v_reply_author = any (v_mentions))
     and not public.is_viewing_chat(p_channel_id, v_reply_author)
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
$function$;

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
  -- "I'm out" / "I'm free" posts: everyone already gets the spontaneous push.
  if coalesce(current_setting('gg.out_status', true), '') = 'on' then
    return new;
  end if;
  select * into v_channel from public.chat_channels where id = new.channel_id;
  if v_channel.kind = 'announcements' then
    return new;
  end if;
  v_sender := coalesce(public.member_short_name(new.sender_id), 'Someone');

  -- One notification per chat (same tag): with more unread it says how many, and shows
  -- who wrote the latest one.
  insert into public.notification_deliveries (club_id, user_id, chat_message_id, collapse_key, title, body, url,
                                              group_count, group_label)
  select new.club_id, r.user_id, new.id, 'chat:' || replace(new.channel_id::text, '-', ''),
         case
           when r.unread > 1 and v_channel.kind = 'direct' then
             v_sender || ' · ' || public.count_label(r.unread) || ' new messages'
           when r.unread > 1 then
             v_channel.name || ' · ' || public.count_label(r.unread) || ' new messages'
           when v_channel.kind = 'direct' then v_sender || ' wrote you'
           else v_sender || ' wrote in ' || v_channel.name
         end,
         -- Several unread: the last 5, one per line (the phone's down arrow shows them all).
         case when r.unread > 1 then left(
                coalesce(public.chat_unread_lines(new.channel_id, r.user_id, v_channel.kind = 'direct', new.id)
                         || E'\n', '')
                || case when v_channel.kind = 'direct' then left(public.message_preview(new), 120)
                        else v_sender || ': ' || left(public.message_preview(new), 120) end, 650)
              else left(public.message_preview(new), 200) end,
         '/chat/' || v_channel.slug,
         greatest(r.unread, 1)::int,
         case when v_channel.kind = 'direct' then v_sender else v_channel.name end
  from (
    select m.user_id,
           (select count(*) from (
              select 1 from public.chat_messages x
               where x.channel_id = new.channel_id and x.kind = 'user' and x.deleted_at is null
                 and x.sender_id is distinct from m.user_id
                 and x.created_at > coalesce((select rs.last_read_at from public.chat_read_states rs
                                               where rs.channel_id = new.channel_id
                                                 and rs.user_id = m.user_id), '-infinity')
               limit 100) c) as unread
      from public.club_members m
     where m.club_id = new.club_id and m.status = 'active'
       and m.user_id = any (public.channel_audience(new.channel_id))
       and m.user_id is distinct from new.sender_id
       and not (m.user_id = any (new.mentions))
       -- Replied-to person: gets "X replied to you" from send_message instead.
       and m.user_id is distinct from (select rm.sender_id from public.chat_messages rm where rm.id = new.reply_to)
       and public.wants_push(m.user_id, 'chat_message')
       and not exists (select 1 from public.chat_channel_members cm
                       where cm.channel_id = new.channel_id and cm.user_id = m.user_id and cm.muted)
       and not public.is_viewing_chat(new.channel_id, m.user_id)
       and not exists (select 1 from public.chat_read_states rs
                       where rs.channel_id = new.channel_id and rs.user_id = m.user_id
                         and rs.last_read_at >= now() - interval '30 seconds')
  ) r
  on conflict do nothing;
  return new;
end;
$function$;

revoke execute on function public.is_viewing_chat(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.touch_chat_view(uuid, boolean) from public, anon;
grant execute on function public.touch_chat_view(uuid, boolean) to authenticated;
