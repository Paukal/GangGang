-- Hidden photos, presents and editing other people's messages.
--
-- * Hidden photo (view_once): photos only. Nobody sees it before opening; open_hidden_photo()
--   lets each person (not the sender) open it once, and the storage rule only lets them load the
--   file for 2 minutes after that (the app shows it for 3 seconds). It looks like a present
--   (also in previews and notifications) until opened. Once everyone in the chat has
--   opened it, it's deleted a minute later by expire_timed_messages(); unopened ones go after 7 days.
-- * Present (gift): photos/videos shown wrapped until tapped (the wrapping is in the app). The
--   sender picks it when sending and can wrap/unwrap their own photos later; admins anyone's.
-- * An admin can switch on "photos as presents" for a member: their future channel photos
--   (not private chats) are sent wrapped. Only admins can see who has it.
-- * Anyone can edit someone else's text message (sent in the last 24 hours) once a day (Vilnius day). It costs 5 points
--   (a -5 'edit' row in points_ledger) and needs at least 5 points. Others see "edited by X"; the
--   author sees nothing (no mark, no history, no notification); admins see every edit.

alter table public.chat_messages
  add column view_once boolean not null default false,
  add column gift boolean not null default false,
  add column opened_by uuid[] not null default '{}';
grant select (view_once, gift, opened_by) on public.chat_messages to authenticated;

-- Who edited someone else's message (null = the author's own edit). Those rows are hidden from
-- the message's author (admins see everything), so the author doesn't know it was changed.
alter table public.chat_message_edits
  add column editor_id uuid references public.profiles (id) on delete set null;
drop policy chat_message_edits_select on public.chat_message_edits;
create policy chat_message_edits_select on public.chat_message_edits for select to authenticated
  using (public.can_see_channel(channel_id)
         and (editor_id is null
              or coalesce(public.is_club_admin(club_id), false)
              or exists (select 1 from public.chat_messages m
                          where m.id = message_id and m.sender_id is distinct from (select auth.uid()))));

-- edit_message() writes the history row for an edit by someone else itself.
create or replace function public.chat_messages_keep_edit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.deleted_at is not null and old.deleted_at is null then
    delete from public.chat_message_edits where message_id = new.id;
  elsif new.deleted_at is null and new.edited_at is not null
        and new.body is distinct from old.body
        and coalesce(current_setting('gg.others_edit', true), '') <> 'on' then
    insert into public.chat_message_edits (message_id, channel_id, club_id, body, edited_at)
    values (new.id, new.channel_id, new.club_id, old.body, coalesce(new.edited_at, now()));
  end if;
  return null;
end;
$$;
create index chat_messages_view_once_idx on public.chat_messages (channel_id) where view_once;

-- When each person opened a hidden photo (the storage rule reads it; no client access).
create table public.chat_hidden_views (
  message_id uuid not null references public.chat_messages (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  opened_at  timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (message_id, user_id)
);
create trigger chat_hidden_views_updated_at before update on public.chat_hidden_views
  for each row execute function public.set_updated_at();
alter table public.chat_hidden_views enable row level security;
create policy "no client access" on public.chat_hidden_views
  for select to authenticated using (false);

-- Members whose channel photos always arrive as presents (set by an admin; only admins see it).
create table public.gift_photo_members (
  club_id    uuid not null references public.clubs (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (club_id, user_id)
);
create trigger gift_photo_members_updated_at before update on public.gift_photo_members
  for each row execute function public.set_updated_at();
alter table public.gift_photo_members enable row level security;
create policy "admins read" on public.gift_photo_members
  for select to authenticated using (public.is_club_admin(club_id));
grant select on public.gift_photo_members to authenticated;

alter table public.points_ledger drop constraint points_ledger_kind_check;
alter table public.points_ledger add constraint points_ledger_kind_check
  check (kind in ('attended', 'organized', 'failed', 'photo', 'edit'));

drop function public.send_message_before(timestamptz, uuid, text, uuid, jsonb, uuid[], boolean, uuid, integer);
drop function public.send_message(uuid, text, uuid, jsonb, uuid[], boolean, uuid, integer);

create function public.send_message(p_channel_id uuid, p_body text, p_client_id uuid DEFAULT NULL::uuid, p_photos jsonb DEFAULT '[]'::jsonb, p_mentions uuid[] DEFAULT '{}'::uuid[], p_forwarded boolean DEFAULT false, p_reply_to uuid DEFAULT NULL::uuid, p_expires_in integer DEFAULT NULL::integer, p_view_once boolean DEFAULT false, p_gift boolean DEFAULT false)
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
  v_gift    boolean;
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

  -- Hidden photo: photos only, no text; opened once by each person, for 5 seconds.
  if coalesce(p_view_once, false) then
    if v_photos = '[]'::jsonb or exists (select 1 from jsonb_array_elements(v_photos) e where e ? 'kind') then
      raise exception 'Only photos can be disappearing surprises' using errcode = 'P0001';
    end if;
    if char_length(btrim(coalesce(p_body, ''))) > 0 then
      raise exception 'A disappearing surprise can''t have text' using errcode = 'P0001';
    end if;
    if coalesce(p_forwarded, false) then
      raise exception 'Disappearing surprises can''t be forwarded' using errcode = 'P0001';
    end if;
  end if;
  -- Present: photos or videos wrapped until tapped.
  if coalesce(p_gift, false) and (coalesce(p_view_once, false) or v_photos = '[]'::jsonb
                                  or v_photos @> '[{"kind":"audio"}]') then
    raise exception 'Only photos and videos can be wrapped' using errcode = 'P0001';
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

  -- An admin can have someone's channel photos always arrive as presents (not in private chats).
  v_gift := coalesce(p_gift, false)
    or (v_channel.kind <> 'direct' and not coalesce(p_view_once, false) and v_photos <> '[]'::jsonb
        and not v_photos @> '[{"kind":"audio"}]'
        and exists (select 1 from public.gift_photo_members g
                     where g.club_id = v_channel.club_id and g.user_id = v_uid));

  insert into public.chat_messages (channel_id, club_id, sender_id, body, client_id, photos, mentions, forwarded,
                                    reply_to, expires_at, view_once, gift)
  values (p_channel_id, v_channel.club_id, v_uid, btrim(coalesce(p_body, '')), p_client_id, v_photos, v_mentions,
          coalesce(p_forwarded, false), p_reply_to,
          case when p_expires_in is not null then now() + make_interval(secs => p_expires_in)
               -- Unopened hidden photos go after a week.
               when coalesce(p_view_once, false) then now() + interval '7 days' end,
          coalesce(p_view_once, false), v_gift)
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

CREATE OR REPLACE FUNCTION public.can_access_chat_photo(p_name text, p_write boolean)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_parts   text[] := storage.foldername(p_name);
  v_channel uuid;
begin
  if coalesce(array_length(v_parts, 1), 0) < 3
     or v_parts[1] !~ '^[0-9a-f-]{36}$' or v_parts[2] !~ '^[0-9a-f-]{36}$' then
    return false;
  end if;
  v_channel := v_parts[2]::uuid;
  if not exists (select 1 from public.chat_channels c
                 where c.id = v_channel and c.club_id = v_parts[1]::uuid)
     or not coalesce(public.can_see_channel(v_channel), false) then
    return false;
  end if;
  if p_write then
    return v_parts[3] = (select auth.uid())::text
       and not exists (select 1 from public.chat_channels c where c.id = v_channel and c.is_archived);
  end if;
  -- Hidden photos: only their sender, or someone who opened it in the last 2 minutes.
  if exists (select 1 from public.chat_messages m
              where m.channel_id = v_channel and m.view_once
                and m.photos @> jsonb_build_array(jsonb_build_object('path', p_name))) then
    return exists (
      select 1 from public.chat_messages m
       where m.channel_id = v_channel and m.view_once
         and m.photos @> jsonb_build_array(jsonb_build_object('path', p_name))
         and (m.sender_id = (select auth.uid())
              or exists (select 1 from public.chat_hidden_views v
                          where v.message_id = m.id and v.user_id = (select auth.uid())
                            and v.opened_at > now() - interval '2 minutes')));
  end if;
  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION public.chat_overview(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(jsonb_agg(row_to_json(x)::jsonb order by x.position, x.name), '[]')
  from (
    select c.id, c.slug, c.name, c.description, c.kind, c.position, c.is_archived,
           c.visibility, c.expires_at, c.created_by, c.photo_path, c.clears_each_turn,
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
           (select jsonb_build_object('body', case
                                        when m.expires_at is not null or (m.body ~ '^ggenc1\.[A-Za-z0-9_-]+\.\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$')
                                          then public.message_preview(m)
                                        else left(m.body, 140) end,
                                      'kind', m.kind, 'created_at', m.created_at,
                                      'deleted', m.deleted_at is not null, 'sender_id', m.sender_id,
                                      'media', case when m.view_once or m.gift then 'gift'
                                                    when m.expires_at is not null then null
                                                    when m.location is not null then 'location'
                                                    when m.photos @> '[{"kind":"audio"}]' then 'audio'
                                                    when m.photos @> '[{"kind":"video"}]' then 'video'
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
$function$;

CREATE OR REPLACE FUNCTION public.message_preview(p_msg chat_messages)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select case
    -- Disappearing photos look like presents, so nobody can tell them apart before opening.
    when p_msg.view_once or p_msg.gift then '🎁 Surprise'
    -- Self-destructing: the text doesn't stay in notifications or chat previews.
    when p_msg.expires_at is not null then '⏱ Self-destructing message'
    when (p_msg.body ~ '^ggenc1\.[A-Za-z0-9_-]+\.\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$') then 'Encrypted text'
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
$function$;

create function public.send_message_before(p_deadline timestamptz, p_channel_id uuid, p_body text,
  p_client_id uuid default null, p_photos jsonb default '[]', p_mentions uuid[] default '{}',
  p_forwarded boolean default false, p_reply_to uuid default null, p_expires_in integer default null,
  p_view_once boolean default false, p_gift boolean default false)
returns public.chat_messages
language plpgsql
set search_path = ''
as $$
begin
  if p_deadline is null or not pg_catalog.isfinite(p_deadline) or p_deadline <= pg_catalog.clock_timestamp() then
    raise exception 'Message send deadline expired' using errcode = 'P7501';
  end if;

  return public.send_message(p_channel_id, p_body, p_client_id, p_photos, p_mentions,
    p_forwarded, p_reply_to, p_expires_in, p_view_once, p_gift);
end;
$$;

create function public.open_hidden_photo(p_message_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_msg public.chat_messages;
  v_opened uuid[];
begin
  select * into v_msg from public.chat_messages where id = p_message_id for update;
  if v_msg.id is null or v_msg.deleted_at is not null or not v_msg.view_once
     or not coalesce(public.can_see_channel(v_msg.channel_id), false) then
    raise exception 'This photo is gone' using errcode = 'P0001';
  end if;
  if v_msg.sender_id = v_uid then
    raise exception 'You sent this photo' using errcode = 'P0001';
  end if;
  if v_uid = any (v_msg.opened_by) then
    raise exception 'You already opened this photo' using errcode = 'P0001';
  end if;

  insert into public.chat_hidden_views (message_id, user_id) values (v_msg.id, v_uid)
  on conflict do nothing;
  v_opened := v_msg.opened_by || v_uid;
  update public.chat_messages
     set opened_by = v_opened,
         -- Everyone who can see it has opened it: gone in a minute.
         expires_at = case
           when not exists (select 1 from unnest(public.channel_audience(v_msg.channel_id)) u
                             where u is distinct from v_msg.sender_id and not (u = any (v_opened)))
             then least(coalesce(expires_at, 'infinity'::timestamptz), now() + interval '1 minute')
           else expires_at end
   where id = v_msg.id;
  return v_msg.photos;
end;
$$;

create function public.set_message_gift(p_message_id uuid, p_gift boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_msg public.chat_messages;
begin
  select * into v_msg from public.chat_messages where id = p_message_id;
  -- The sender can wrap or unwrap their own photos; admins anyone's.
  if v_msg.id is null or not coalesce(public.can_see_channel(v_msg.channel_id), false)
     or not (v_msg.sender_id = (select auth.uid()) or coalesce(public.is_club_admin(v_msg.club_id), false)) then
    raise exception 'You can only wrap your own photos' using errcode = '42501';
  end if;
  if v_msg.deleted_at is not null or v_msg.view_once or v_msg.photos = '[]'::jsonb
     or v_msg.photos @> '[{"kind":"audio"}]' then
    raise exception 'Only photos and videos can be wrapped' using errcode = 'P0001';
  end if;
  update public.chat_messages set gift = coalesce(p_gift, false) where id = v_msg.id;
end;
$$;

create function public.set_member_gift_photos(p_club_id uuid, p_user_id uuid, p_on boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not coalesce(public.is_club_admin(p_club_id), false) then
    raise exception 'Only admins can change this' using errcode = '42501';
  end if;
  if not exists (select 1 from public.club_members m where m.club_id = p_club_id and m.user_id = p_user_id) then
    raise exception 'Member not found' using errcode = 'P0001';
  end if;
  if coalesce(p_on, false) then
    insert into public.gift_photo_members (club_id, user_id, created_by)
    values (p_club_id, p_user_id, (select auth.uid()))
    on conflict do nothing;
  else
    delete from public.gift_photo_members where club_id = p_club_id and user_id = p_user_id;
  end if;
end;
$$;

-- Own messages: free, any time. Someone else's text message: once a day, 5 points.
create or replace function public.edit_message(p_message_id uuid, p_body text)
returns public.chat_messages
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_msg   public.chat_messages;
  v_body  text := btrim(coalesce(p_body, ''));
  v_tz    text;
  v_points int;
begin
  select * into v_msg from public.chat_messages where id = p_message_id for update;
  if v_msg.id is null or v_msg.kind <> 'user' or v_msg.deleted_at is not null
     or not coalesce(public.can_see_channel(v_msg.channel_id), false) then
    raise exception 'Message not found' using errcode = '42501';
  end if;

  if v_msg.sender_id = v_uid then
    if char_length(v_body) = 0 and jsonb_array_length(v_msg.photos) = 0 then
      raise exception 'Message is empty' using errcode = 'P0001';
    end if;
    update public.chat_messages set body = v_body, edited_at = now()
     where id = v_msg.id returning * into v_msg;
    return v_msg;
  end if;

  -- Someone else's message.
  if char_length(v_body) = 0 then
    raise exception 'Message is empty' using errcode = 'P0001';
  end if;
  if char_length(btrim(v_msg.body)) = 0 or v_msg.view_once or v_msg.expires_at is not null
     or v_msg.body ~ '^ggenc1\.' then
    raise exception 'This message can''t be edited' using errcode = 'P0001';
  end if;
  if v_body = btrim(v_msg.body) then
    raise exception 'Nothing changed' using errcode = 'P0001';
  end if;
  if v_msg.created_at < now() - interval '24 hours' then
    raise exception 'You can only edit messages from the last 24 hours' using errcode = 'P0001';
  end if;
  select coalesce(timezone, 'Europe/Vilnius') into v_tz from public.clubs where id = v_msg.club_id;
  -- One a day per person (serialised so two quick taps can't both pass).
  perform pg_advisory_xact_lock(hashtextextended('edit-others:' || v_uid, 0));
  if exists (select 1 from public.points_ledger l
              where l.club_id = v_msg.club_id and l.user_id = v_uid and l.kind = 'edit'
                and (l.created_at at time zone v_tz)::date = (now() at time zone v_tz)::date) then
    raise exception 'You''ve used today''s edit. You get a new one at midnight.' using errcode = 'P0001';
  end if;
  select s.points into v_points from public.club_scores_internal(v_msg.club_id) s where s.user_id = v_uid;
  if coalesce(v_points, 0) < 5 then
    raise exception 'Editing someone''s message costs 5 points. You have %.', coalesce(v_points, 0)
      using errcode = 'P0001';
  end if;

  insert into public.points_ledger (club_id, user_id, kind, delta, points, source, reason, created_by)
  values (v_msg.club_id, v_uid, 'edit', -1, 5, 'auto',
          'Edited someone''s message', v_uid);
  -- Kept quiet: no "edited" mark on the message and no notification; the history row (with the
  -- editor) is what others see, and its policy hides it from the author.
  insert into public.chat_message_edits (message_id, channel_id, club_id, body, edited_at, editor_id)
  values (v_msg.id, v_msg.channel_id, v_msg.club_id, v_msg.body, now(), v_uid);
  perform set_config('gg.others_edit', 'on', true);
  update public.chat_messages set body = v_body where id = v_msg.id returning * into v_msg;
  perform set_config('gg.others_edit', 'off', true);
  return v_msg;
end;
$$;

revoke all on function public.send_message(uuid, text, uuid, jsonb, uuid[], boolean, uuid, integer, boolean, boolean) from public, anon;
revoke all on function public.send_message_before(timestamptz, uuid, text, uuid, jsonb, uuid[], boolean, uuid, integer, boolean, boolean) from public, anon;
revoke all on function public.open_hidden_photo(uuid) from public, anon;
revoke all on function public.set_message_gift(uuid, boolean) from public, anon;
revoke all on function public.edit_message(uuid, text) from public, anon;
revoke all on function public.set_member_gift_photos(uuid, uuid, boolean) from public, anon;
grant execute on function public.set_member_gift_photos(uuid, uuid, boolean) to authenticated;
grant execute on function public.send_message(uuid, text, uuid, jsonb, uuid[], boolean, uuid, integer, boolean, boolean) to authenticated;
grant execute on function public.send_message_before(timestamptz, uuid, text, uuid, jsonb, uuid[], boolean, uuid, integer, boolean, boolean) to authenticated;
grant execute on function public.open_hidden_photo(uuid) to authenticated;
grant execute on function public.set_message_gift(uuid, boolean) to authenticated;
grant execute on function public.edit_message(uuid, text) to authenticated;
