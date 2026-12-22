-- * Admins can set a different organizer on an event (e.g. a past event someone else organized).
-- * Latest activity: comments on and reactions to someone's mood.
-- * Changing a chat's photo or wallpaper posts "Oskaras changed the chat wallpaper" in that chat
--   (a system line; system lines send no push).

-- 1. Event organizer -------------------------------------------------------------------------------

create function public.set_event_organizer(p_event_id uuid, p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event public.events;
begin
  select * into v_event from public.events where id = p_event_id;
  if v_event.id is null or not coalesce(public.is_club_admin(v_event.club_id), false) then
    raise exception 'Only admins can change the organizer' using errcode = '42501';
  end if;
  if p_user_id is null or not exists (select 1 from public.club_members m
                                       where m.club_id = v_event.club_id and m.user_id = p_user_id) then
    raise exception 'Pick a club member' using errcode = 'P0001';
  end if;
  update public.events set organizer_id = p_user_id
   where id = v_event.id and organizer_id is distinct from p_user_id;
end;
$$;

-- 2. Mood comments and reactions in Latest activity ------------------------------------------------

alter table public.club_activity drop constraint club_activity_kind_check;
alter table public.club_activity add constraint club_activity_kind_check
  check (kind in ('photo_changed', 'photo_comment', 'mood', 'photo_reaction', 'organized',
                  'mood_comment', 'mood_reaction'));

-- One "commented on X's mood" per person and mood (the newest comment moves it to the top).
create function public.activity_mood_comment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.mood_replies := case when tg_op = 'DELETE' then old else new end;
begin
  delete from public.club_activity
   where kind = 'mood_comment' and actor_id = r.user_id and target_id = r.author_id and week_id = r.week_id;
  if r.user_id = r.author_id then
    return null;
  end if;
  if tg_op = 'DELETE' and not exists (select 1 from public.mood_replies x
                                        where x.week_id = r.week_id and x.author_id = r.author_id
                                          and x.user_id = r.user_id) then
    return null;
  end if;
  insert into public.club_activity (club_id, actor_id, kind, target_id, week_id)
  select w.club_id, r.user_id, 'mood_comment', r.author_id, r.week_id
    from public.weeks w
   where w.id = r.week_id
     and exists (select 1 from public.club_members m
                  where m.club_id = w.club_id and m.user_id = r.user_id and m.status = 'active')
     and exists (select 1 from public.club_members m
                  where m.club_id = w.club_id and m.user_id = r.author_id and m.status = 'active');
  return null;
end;
$$;
create trigger mood_replies_activity after insert or delete on public.mood_replies
  for each row execute function public.activity_mood_comment();

create function public.activity_mood_reaction()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.mood_comment_likes := case when tg_op = 'DELETE' then old else new end;
begin
  delete from public.club_activity
   where kind = 'mood_reaction' and actor_id = r.user_id and target_id = r.author_id and week_id = r.week_id;
  if tg_op = 'DELETE' or r.user_id = r.author_id then
    return null;
  end if;
  insert into public.club_activity (club_id, actor_id, kind, target_id, week_id, emoji)
  select w.club_id, r.user_id, 'mood_reaction', r.author_id, r.week_id, coalesce(r.emoji, '👍')
    from public.weeks w
   where w.id = r.week_id
     and exists (select 1 from public.club_members m
                  where m.club_id = w.club_id and m.user_id = r.user_id and m.status = 'active')
     and exists (select 1 from public.club_members m
                  where m.club_id = w.club_id and m.user_id = r.author_id and m.status = 'active');
  return null;
end;
$$;
create trigger mood_comment_likes_activity after insert or update of emoji or delete on public.mood_comment_likes
  for each row execute function public.activity_mood_reaction();

-- 3. "changed the chat wallpaper / photo" ----------------------------------------------------------

create function public.post_channel_change(p_channel public.chat_channels, p_user_id uuid, p_what text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.chat_messages (channel_id, club_id, sender_id, kind, body)
  values (p_channel.id, p_channel.club_id, null, 'system',
          coalesce(public.member_short_name(p_user_id), 'Someone') || ' ' || p_what);
$$;

CREATE OR REPLACE FUNCTION public.set_channel_wallpaper(p_channel_id uuid, p_path text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := (select auth.uid());
  v_ch  public.chat_channels;
begin
  select * into v_ch from public.chat_channels where id = p_channel_id;
  if v_ch.id is null or not coalesce(public.can_see_channel(p_channel_id), false)
     or not exists (select 1 from public.club_members m
                    where m.club_id = v_ch.club_id and m.user_id = v_uid and m.status = 'active')
     or (v_ch.kind = 'direct' and not exists (
           select 1 from public.chat_channel_members cm
            where cm.channel_id = v_ch.id and cm.user_id = v_uid and cm.is_member)) then
    raise exception 'Channel not found' using errcode = '42501';
  end if;
  if p_path is not null and (
       split_part(p_path, '/', 1) <> v_uid::text
       or not exists (select 1 from storage.objects o where o.bucket_id = 'avatars' and o.name = p_path))
  then
    raise exception 'Upload the photo first' using errcode = 'P0001';
  end if;
  if v_ch.wallpaper_path is not distinct from p_path then
    return;
  end if;
  update public.chat_channels set wallpaper_path = p_path where id = v_ch.id;
  perform public.post_channel_change(v_ch, v_uid,
    case when p_path is null then 'removed the chat wallpaper' else 'changed the chat wallpaper' end);
end;
$function$;

CREATE OR REPLACE FUNCTION public.set_channel_photo(p_channel_id uuid, p_path text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := (select auth.uid());
  v_ch  public.chat_channels;
begin
  select * into v_ch from public.chat_channels where id = p_channel_id;
  -- Anyone in the club who can see the channel; never private 1-to-1 chats.
  if v_ch.id is null or not coalesce(public.can_see_channel(p_channel_id), false)
     or not exists (select 1 from public.club_members m
                    where m.club_id = v_ch.club_id and m.user_id = v_uid and m.status = 'active') then
    raise exception 'Channel not found' using errcode = '42501';
  end if;
  if v_ch.kind = 'direct' then
    raise exception 'Private chats show the other person''s photo' using errcode = 'P0001';
  end if;
  if p_path is not null and (
       split_part(p_path, '/', 1) <> v_uid::text
       or not exists (select 1 from storage.objects o where o.bucket_id = 'avatars' and o.name = p_path))
  then
    raise exception 'Upload the photo first' using errcode = 'P0001';
  end if;
  if v_ch.photo_path is not distinct from p_path then
    return;
  end if;
  update public.chat_channels set photo_path = p_path where id = v_ch.id;
  perform public.post_channel_change(v_ch, v_uid,
    case when p_path is null then 'removed the chat photo' else 'changed the chat photo' end);
end;
$function$;

revoke execute on function public.activity_mood_comment() from public, anon, authenticated;
revoke execute on function public.activity_mood_reaction() from public, anon, authenticated;
revoke execute on function public.post_channel_change(public.chat_channels, uuid, text) from public, anon, authenticated;
revoke execute on function public.set_event_organizer(uuid, uuid) from public, anon;
grant execute on function public.set_event_organizer(uuid, uuid) to authenticated;
