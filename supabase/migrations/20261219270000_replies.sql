-- Replies (2026-12-19).
-- 1. Chat: reply to a message. chat_messages.reply_to points at a message in the same chat; the
--    person replied to is told like a mention ("Tomas replied to you", even in a muted chat)
--    instead of the ordinary message push. send_message gains p_reply_to (replaced, not overloaded).
-- 2. Profile photo comments: reply to a comment (one level: a reply to a reply joins the same
--    thread) and like comments (👍). The comment's author hears about both.

-- 1. Chat replies --------------------------------------------------------------------------------

alter table public.chat_messages
  add column reply_to uuid references public.chat_messages (id) on delete set null;
create index chat_messages_reply_to_idx on public.chat_messages (reply_to) where reply_to is not null;

drop function public.send_message(uuid, text, uuid, jsonb, uuid[], boolean);

create function public.send_message(p_channel_id uuid, p_body text, p_client_id uuid DEFAULT NULL::uuid, p_photos jsonb DEFAULT '[]'::jsonb, p_mentions uuid[] DEFAULT '{}'::uuid[], p_forwarded boolean DEFAULT false, p_reply_to uuid DEFAULT NULL::uuid)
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

  insert into public.chat_messages (channel_id, club_id, sender_id, body, client_id, photos, mentions, forwarded, reply_to)
  values (p_channel_id, v_channel.club_id, v_uid, btrim(coalesce(p_body, '')), p_client_id, v_photos, v_mentions,
          coalesce(p_forwarded, false), p_reply_to)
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
$function$
;

create or replace function public.chat_enqueue_push()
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
    -- Replied-to person: gets "X replied to you" from send_message instead.
    and m.user_id is distinct from (select r.sender_id from public.chat_messages r where r.id = new.reply_to)
    and public.wants_push(m.user_id, 'chat_message')
    and not exists (select 1 from public.chat_channel_members cm
                    where cm.channel_id = new.channel_id and cm.user_id = m.user_id and cm.muted)
    and not exists (select 1 from public.chat_read_states rs
                    where rs.channel_id = new.channel_id and rs.user_id = m.user_id
                      and rs.last_read_at >= now() - interval '30 seconds')
  on conflict do nothing;
  return new;
end;
$function$
;

-- 2. Photo comment replies and likes ---------------------------------------------------------------

alter table public.profile_photo_comments
  add column reply_to uuid references public.profile_photo_comments (id) on delete cascade;
create index profile_photo_comments_reply_idx on public.profile_photo_comments (reply_to) where reply_to is not null;

create table public.profile_photo_comment_likes (
  comment_id uuid not null references public.profile_photo_comments (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (comment_id, user_id)
);
create index profile_photo_comment_likes_user_idx on public.profile_photo_comment_likes (user_id);
create trigger profile_photo_comment_likes_updated_at before update on public.profile_photo_comment_likes
  for each row execute function public.set_updated_at();
alter table public.profile_photo_comment_likes enable row level security;
grant select on public.profile_photo_comment_likes to authenticated;
-- Writes go through set_photo_comment_like (no insert/update/delete grants or policies).
create policy "club members read comment likes" on public.profile_photo_comment_likes
  for select to authenticated
  using (exists (select 1 from public.profile_photo_comments c
                 where c.id = comment_id
                   and (c.owner_id = (select auth.uid()) or public.shares_club_with(c.owner_id))));

drop function public.add_photo_comment(uuid, text);

create function public.add_photo_comment(p_owner_id uuid, p_body text, p_reply_to uuid default null)
returns public.profile_photo_comments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_key    text;
  v_club   uuid;
  v_target public.profile_photo_comments;  -- the comment tapped "Reply" on
  v_thread uuid;                            -- the top-level comment of that thread
  v_row    public.profile_photo_comments;
  v_name   text;
begin
  v_club := case when p_owner_id = v_uid
                 then (select m.club_id from public.club_members m
                        where m.user_id = v_uid and m.status = 'active' limit 1)
                 else public.shared_club_id(p_owner_id) end;
  v_key := public.profile_photo_key(p_owner_id);
  if v_club is null or v_key is null then
    raise exception 'Photo not found' using errcode = '42501';
  end if;
  if char_length(btrim(coalesce(p_body, ''))) = 0 then
    raise exception 'Comment is empty' using errcode = 'P0001';
  end if;
  if p_reply_to is not null then
    select * into v_target from public.profile_photo_comments
    where id = p_reply_to and owner_id = p_owner_id and photo_key = v_key;
    if v_target.id is null then
      raise exception 'That comment is gone' using errcode = 'P0001';
    end if;
    -- One level: a reply to a reply joins the same thread.
    v_thread := coalesce(v_target.reply_to, v_target.id);
  end if;

  insert into public.profile_photo_comments (owner_id, photo_key, user_id, body, reply_to)
  values (p_owner_id, v_key, v_uid, left(btrim(p_body), 500), v_thread)
  returning * into v_row;

  v_name := coalesce(public.member_short_name(v_uid), 'Someone');
  if v_target.id is not null and v_target.user_id <> v_uid then
    perform public.enqueue_notifications(
      v_club, array[v_target.user_id], 'photo',
      v_name || ' replied to your comment', left(v_row.body, 500),
      case when v_target.user_id = p_owner_id then '/profile' else '/members/' || p_owner_id end,
      'photo-reply:' || v_row.id);
  end if;
  if p_owner_id <> v_uid and p_owner_id is distinct from v_target.user_id then
    perform public.enqueue_notifications(
      v_club, array[p_owner_id], 'photo',
      v_name || ' commented on your profile photo',
      left(v_row.body, 500), '/profile', 'photo-comment:' || v_row.id);
  end if;
  return v_row;
end;
$$;

-- Like (true) or unlike (false) a comment; returns its like count. Not your own.
create function public.set_photo_comment_like(p_comment_id uuid, p_liked boolean)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_c    public.profile_photo_comments;
  v_club uuid;
begin
  select * into v_c from public.profile_photo_comments where id = p_comment_id;
  if v_c.id is null or not (v_c.owner_id = v_uid or coalesce(public.shares_club_with(v_c.owner_id), false)) then
    raise exception 'Comment not found' using errcode = '42501';
  end if;
  if v_c.user_id = v_uid then
    raise exception 'You can''t like your own comment' using errcode = 'P0001';
  end if;
  if coalesce(p_liked, false) then
    insert into public.profile_photo_comment_likes (comment_id, user_id)
    values (p_comment_id, v_uid) on conflict do nothing;
    if found then
      v_club := public.shared_club_id(v_c.user_id);
      if v_club is not null then
        perform public.enqueue_notifications(
          v_club, array[v_c.user_id], 'photo',
          coalesce(public.member_short_name(v_uid), 'Someone') || ' liked your comment',
          left(v_c.body, 500),
          case when v_c.user_id = v_c.owner_id then '/profile' else '/members/' || v_c.owner_id end,
          'photo-comment-like:' || p_comment_id || ':' || v_uid);
      end if;
    end if;
  else
    delete from public.profile_photo_comment_likes where comment_id = p_comment_id and user_id = v_uid;
  end if;
  return (select count(*)::int from public.profile_photo_comment_likes where comment_id = p_comment_id);
end;
$$;

-- Privileges -------------------------------------------------------------------------------------

revoke execute on function public.send_message(uuid, text, uuid, jsonb, uuid[], boolean, uuid) from public, anon;
grant execute on function public.send_message(uuid, text, uuid, jsonb, uuid[], boolean, uuid) to authenticated;
revoke execute on function public.chat_enqueue_push() from public, anon, authenticated;
revoke execute on function public.add_photo_comment(uuid, text, uuid) from public, anon;
grant execute on function public.add_photo_comment(uuid, text, uuid) to authenticated;
revoke execute on function public.set_photo_comment_like(uuid, boolean) from public, anon;
grant execute on function public.set_photo_comment_like(uuid, boolean) to authenticated;
