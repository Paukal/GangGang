-- Club emoji (2026-12-19): members add their own emoji from a photo or an animated GIF, then use
-- them in messages (typed as :name:) and in reactions. At most 50 per club.

create table public.club_emoji (
  id         uuid primary key default gen_random_uuid(),
  club_id    uuid not null references public.clubs (id) on delete cascade,
  name       text not null check (name ~ '^[a-z0-9_]{2,32}$'),
  path       text not null,
  animated   boolean not null default false,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (club_id, name)
);
create trigger club_emoji_updated_at before update on public.club_emoji
  for each row execute function public.set_updated_at();

alter table public.club_emoji enable row level security;
create policy club_emoji_select on public.club_emoji
  for select to authenticated using (public.is_club_member(club_id));
-- Adding and removing go through add_club_emoji / delete_club_emoji (limit, name and file checks).
grant select on public.club_emoji to authenticated;

-- Images: private bucket, one folder per club: <club_id>/<uuid>.<ext>. Static images are shrunk to
-- 128 px WebP in the app; GIFs are kept as they are (to stay animated), so the limit is 1 MB.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('club-emoji', 'club-emoji', false, 1048576, array['image/webp', 'image/png', 'image/gif'])
on conflict (id) do nothing;

create function public.can_use_club_emoji_folder(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((storage.foldername(p_name))[1] ~ '^[0-9a-f-]{36}$'
                  and public.is_club_member(((storage.foldername(p_name))[1])::uuid), false);
$$;

create policy "club emoji: members upload" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'club-emoji' and public.can_use_club_emoji_folder(name));
create policy "club emoji: members read" on storage.objects
  for select to authenticated
  using (bucket_id = 'club-emoji' and public.can_use_club_emoji_folder(name));

create function public.add_club_emoji(p_club_id uuid, p_name text, p_path text, p_animated boolean default false)
returns public.club_emoji
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_name text := lower(btrim(coalesce(p_name, '')));
  v_row  public.club_emoji;
begin
  if not coalesce(public.is_club_member(p_club_id), false) then
    raise exception 'Not a member of this club' using errcode = '42501';
  end if;
  if v_name !~ '^[a-z0-9_]{2,32}$' then
    raise exception 'Use 2–32 letters, numbers or _ for the name' using errcode = 'P0001';
  end if;
  if coalesce(p_path, '') !~ ('^' || p_club_id || '/[A-Za-z0-9_-]+\.(webp|png|gif)$')
     or not exists (select 1 from storage.objects o
                     where o.bucket_id = 'club-emoji' and o.name = p_path and o.owner_id = v_uid::text) then
    raise exception 'Image not found' using errcode = 'P0001';
  end if;
  -- Serialize adds per club so the limit holds.
  perform 1 from public.clubs where id = p_club_id for update;
  if (select count(*) from public.club_emoji where club_id = p_club_id) >= 50 then
    raise exception 'The club already has 50 emoji. Remove one first.' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.club_emoji where club_id = p_club_id and name = v_name) then
    raise exception 'There''s already a :%: emoji', v_name using errcode = 'P0001';
  end if;
  insert into public.club_emoji (club_id, name, path, animated, created_by)
  values (p_club_id, v_name, p_path, coalesce(p_animated, false) or p_path like '%.gif', v_uid)
  returning * into v_row;
  return v_row;
end;
$$;

-- Whoever added it, or an admin, can remove it. Old messages then show the :name: text.
create function public.delete_club_emoji(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.club_emoji;
begin
  select * into v_row from public.club_emoji where id = p_id;
  if v_row.id is null
     or not (v_row.created_by = (select auth.uid()) or coalesce(public.is_club_admin(v_row.club_id), false)) then
    raise exception 'Emoji not found' using errcode = '42501';
  end if;
  delete from public.club_emoji where id = p_id;
  insert into public.storage_cleanup (bucket, name) values ('club-emoji', v_row.path)
  on conflict (bucket, name) do nothing;
  perform public.kick_push_dispatch();
end;
$$;

-- Reactions accept a club emoji (:name:) from a club you're in, as well as ordinary emoji.
create function public.is_reaction_emoji(p_emoji text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when p_emoji ~ '^:[a-z0-9_]{2,32}:$' then exists (
      select 1 from public.club_emoji e
        join public.club_members m on m.club_id = e.club_id
       where e.name = btrim(p_emoji, ':') and m.user_id = (select auth.uid()) and m.status = 'active')
    else char_length(p_emoji) <= 32 and p_emoji !~ '[[:space:]A-Za-z<>"''&]'
  end;
$$;

create or replace function public.set_reaction(p_message_id uuid, p_emoji text)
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
$function$
;

create or replace function public.set_photo_reaction(p_owner_id uuid, p_emoji text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid   uuid := (select auth.uid());
  v_emoji text := nullif(btrim(coalesce(p_emoji, '')), '');
  v_key   text;
  v_club  uuid;
begin
  v_club := public.shared_club_id(p_owner_id);
  v_key := public.profile_photo_key(p_owner_id);
  if v_club is null or v_key is null then
    raise exception 'Photo not found' using errcode = '42501';
  end if;
  if p_owner_id = v_uid then
    raise exception 'You can''t react to your own photo' using errcode = 'P0001';
  end if;
  if v_emoji is not null and not coalesce(public.is_reaction_emoji(v_emoji), false) then
    raise exception 'Not an emoji' using errcode = 'P0001';
  end if;
  if v_emoji is null then
    delete from public.profile_photo_reactions
     where owner_id = p_owner_id and photo_key = v_key and user_id = v_uid;
    return;
  end if;
  insert into public.profile_photo_reactions (owner_id, photo_key, user_id, emoji)
  values (p_owner_id, v_key, v_uid, v_emoji)
  on conflict (owner_id, photo_key, user_id) do update set emoji = excluded.emoji
    where public.profile_photo_reactions.emoji is distinct from excluded.emoji;
  -- Once per person per photo (same key as the old like notification, so no repeats).
  perform public.enqueue_notifications(
    v_club, array[p_owner_id], 'photo',
    coalesce(public.member_short_name(v_uid), 'Someone') || ' reacted ' || v_emoji || ' to your profile photo', '',
    '/profile', 'photo-like:' || md5(v_key) || ':' || v_uid);
end;
$function$
;

revoke execute on function public.can_use_club_emoji_folder(text) from public, anon;
grant execute on function public.can_use_club_emoji_folder(text) to authenticated;
revoke execute on function public.add_club_emoji(uuid, text, text, boolean) from public, anon;
grant execute on function public.add_club_emoji(uuid, text, text, boolean) to authenticated;
revoke execute on function public.delete_club_emoji(uuid) from public, anon;
grant execute on function public.delete_club_emoji(uuid) to authenticated;
revoke execute on function public.is_reaction_emoji(text) from public, anon, authenticated;
