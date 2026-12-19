-- Likes and comments on profile photos (2026-12-19).
--
-- They belong to one photo: photo_key is the owner's avatar_path (uploads get a new path each
-- time) or their Google picture URL, taken from the profile on the server. A new photo starts
-- with no likes or comments; the old photo's stay with it. Club members only.

create table public.profile_photo_likes (
  owner_id    uuid not null references public.profiles (id) on delete cascade,
  photo_key   text not null check (char_length(photo_key) between 1 and 1000),
  user_id     uuid not null references public.profiles (id) on delete cascade,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (owner_id, photo_key, user_id)
);
create index profile_photo_likes_user_idx on public.profile_photo_likes (user_id);

create table public.profile_photo_comments (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null references public.profiles (id) on delete cascade,
  photo_key   text not null check (char_length(photo_key) between 1 and 1000),
  user_id     uuid not null references public.profiles (id) on delete cascade,
  body        text not null check (char_length(btrim(body)) between 1 and 500),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index profile_photo_comments_photo_idx on public.profile_photo_comments (owner_id, photo_key, created_at);
create index profile_photo_comments_user_idx on public.profile_photo_comments (user_id);

create trigger profile_photo_likes_updated_at before update on public.profile_photo_likes
  for each row execute function public.set_updated_at();
create trigger profile_photo_comments_updated_at before update on public.profile_photo_comments
  for each row execute function public.set_updated_at();

alter table public.profile_photo_likes enable row level security;
alter table public.profile_photo_comments enable row level security;
grant select on public.profile_photo_likes, public.profile_photo_comments to authenticated;
-- Writes go through the functions below (no insert/update/delete grants or policies).
create policy "club members read photo likes" on public.profile_photo_likes
  for select to authenticated
  using (owner_id = (select auth.uid()) or public.shares_club_with(owner_id));
create policy "club members read photo comments" on public.profile_photo_comments
  for select to authenticated
  using (owner_id = (select auth.uid()) or public.shares_club_with(owner_id));

-- The photo someone shows now: uploaded photo, else their Google picture.
create function public.profile_photo_key(p_owner_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(nullif(p.avatar_path, ''),
                  case when p.avatar_url like 'https://%' then p.avatar_url end)
    from public.profiles p where p.id = p_owner_id;
$$;

-- A club the caller and the photo's owner are both in (for notifications).
create function public.shared_club_id(p_user_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select me.club_id
    from public.club_members me
    join public.club_members other on other.club_id = me.club_id
   where me.user_id = (select auth.uid()) and me.status = 'active'
     and other.user_id = p_user_id and other.status in ('active', 'paused')
   order by me.created_at
   limit 1;
$$;

-- Like (true) or unlike (false) someone's current profile photo; returns its like count.
create function public.set_photo_like(p_owner_id uuid, p_liked boolean)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_key  text;
  v_club uuid;
  v_new  boolean := false;
begin
  v_club := public.shared_club_id(p_owner_id);
  v_key := public.profile_photo_key(p_owner_id);
  if v_club is null or v_key is null then
    raise exception 'Photo not found' using errcode = '42501';
  end if;
  if p_owner_id = v_uid then
    raise exception 'You can''t like your own photo' using errcode = 'P0001';
  end if;
  if coalesce(p_liked, false) then
    insert into public.profile_photo_likes (owner_id, photo_key, user_id)
    values (p_owner_id, v_key, v_uid)
    on conflict do nothing;
    v_new := found;
  else
    delete from public.profile_photo_likes
     where owner_id = p_owner_id and photo_key = v_key and user_id = v_uid;
  end if;
  if v_new then
    perform public.enqueue_notifications(
      v_club, array[p_owner_id], 'photo',
      coalesce(public.member_short_name(v_uid), 'Someone') || ' liked your profile photo', '',
      '/profile', 'photo-like:' || md5(v_key) || ':' || v_uid);
  end if;
  return (select count(*)::int from public.profile_photo_likes
           where owner_id = p_owner_id and photo_key = v_key);
end;
$$;

-- Comment on someone's (or your own) current profile photo.
create function public.add_photo_comment(p_owner_id uuid, p_body text)
returns public.profile_photo_comments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_key  text;
  v_club uuid;
  v_row  public.profile_photo_comments;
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
  insert into public.profile_photo_comments (owner_id, photo_key, user_id, body)
  values (p_owner_id, v_key, v_uid, left(btrim(p_body), 500))
  returning * into v_row;
  if p_owner_id <> v_uid then
    perform public.enqueue_notifications(
      v_club, array[p_owner_id], 'photo',
      coalesce(public.member_short_name(v_uid), 'Someone') || ' commented on your profile photo',
      left(v_row.body, 500), '/profile', 'photo-comment:' || v_row.id);
  end if;
  return v_row;
end;
$$;

-- Delete a comment: its author, the photo's owner, or an admin of a shared club.
create function public.delete_photo_comment(p_comment_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_row public.profile_photo_comments;
begin
  select * into v_row from public.profile_photo_comments where id = p_comment_id;
  if v_row.id is null or not (
       v_row.user_id = v_uid or v_row.owner_id = v_uid
       or exists (select 1 from public.club_members m
                   where m.user_id = v_row.owner_id
                     and coalesce(public.is_club_admin(m.club_id), false))) then
    raise exception 'Comment not found' using errcode = '42501';
  end if;
  delete from public.profile_photo_comments where id = p_comment_id;
end;
$$;

alter table public.notifications drop constraint notifications_category_check;
alter table public.notifications add constraint notifications_category_check check (category in (
  'availability_open', 'availability_reminder', 'organizer_assigned', 'organizer_summary',
  'organizer_replacement', 'event_created', 'event_updated', 'event_cancelled', 'event_reminder',
  'monthly_table_reminder', 'chat_message', 'announcement', 'poll', 'reaction', 'mention', 'photo'));
alter table public.notification_preferences drop constraint notification_preferences_category_check;
alter table public.notification_preferences add constraint notification_preferences_category_check check (category in (
  'availability_open', 'availability_reminder', 'organizer_assigned', 'organizer_summary',
  'organizer_replacement', 'event_created', 'event_updated', 'event_cancelled', 'event_reminder',
  'monthly_table_reminder', 'chat_message', 'announcement', 'poll', 'reaction', 'mention', 'photo'));

revoke execute on function
  public.profile_photo_key(uuid),
  public.shared_club_id(uuid),
  public.set_photo_like(uuid, boolean),
  public.add_photo_comment(uuid, text),
  public.delete_photo_comment(uuid)
from public, anon, authenticated;
grant execute on function
  public.set_photo_like(uuid, boolean),
  public.add_photo_comment(uuid, text),
  public.delete_photo_comment(uuid)
to authenticated;
