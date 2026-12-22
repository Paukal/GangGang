-- Mood comments and reactions on any visible mood; a shared photo wallpaper per chat.

-- ---------------------------------------------------------------- reactions on any mood
-- A mood without a text can now get reactions too.
create or replace function public.set_mood_reaction(p_week_id uuid, p_author_id uuid, p_emoji text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_emoji text := nullif(btrim(coalesce(p_emoji, '')), '');
begin
  if not coalesce(public.can_access_week(p_week_id), false) or not exists (
       select 1 from public.weekly_moods
        where week_id = p_week_id and user_id = p_author_id and is_visible) then
    raise exception 'Mood not found' using errcode = '42501';
  end if;
  if p_author_id = v_uid then
    raise exception 'You can''t react to your own mood' using errcode = 'P0001';
  end if;
  if v_emoji is not null and not coalesce(public.is_reaction_emoji(v_emoji), false) then
    raise exception 'Not an emoji' using errcode = 'P0001';
  end if;
  if v_emoji is null then
    delete from public.mood_comment_likes
     where week_id = p_week_id and author_id = p_author_id and user_id = v_uid;
    return;
  end if;
  insert into public.mood_comment_likes (week_id, author_id, user_id, emoji)
  values (p_week_id, p_author_id, v_uid, v_emoji)
  on conflict (week_id, author_id, user_id) do update set emoji = excluded.emoji;
end;
$$;

-- Reactions go when a mood is hidden, or when a text people reacted to is changed
-- (adding a text to a mood keeps them).
create or replace function public.weekly_moods_reset_likes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (old.is_visible and not new.is_visible)
     or (nullif(btrim(old.comment), '') is not null and new.comment is distinct from old.comment) then
    delete from public.mood_comment_likes where week_id = new.week_id and author_id = new.user_id;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------- comments on a mood
create table public.mood_replies (
  id         uuid primary key default gen_random_uuid(),
  week_id    uuid not null,
  author_id  uuid not null,               -- whose mood it is
  user_id    uuid not null references public.profiles (id) on delete cascade,
  body       text not null check (char_length(btrim(body)) between 1 and 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (week_id, author_id) references public.weekly_moods (week_id, user_id) on delete cascade
);
create index mood_replies_mood_idx on public.mood_replies (week_id, author_id, created_at);

create trigger mood_replies_updated_at before update on public.mood_replies
  for each row execute function public.set_updated_at();

alter table public.mood_replies enable row level security;

-- Club members see comments on moods they can see (the mood's owner always sees theirs).
create policy "members read mood replies" on public.mood_replies for select to authenticated
  using (coalesce(public.can_access_week(week_id), false) and exists (
    select 1 from public.weekly_moods m
     where m.week_id = mood_replies.week_id and m.user_id = mood_replies.author_id
       and (m.is_visible or m.user_id = (select auth.uid()))));
-- Writes go through add_mood_reply / delete_mood_reply.
create policy "no direct insert" on public.mood_replies for insert to authenticated with check (false);
create policy "no direct update" on public.mood_replies for update to authenticated using (false);
create policy "no direct delete" on public.mood_replies for delete to authenticated using (false);

grant select on public.mood_replies to authenticated;

create function public.add_mood_reply(p_week_id uuid, p_author_id uuid, p_body text)
returns public.mood_replies
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_body text := btrim(coalesce(p_body, ''));
  v_club uuid;
  v_row  public.mood_replies;
  v_to   uuid[];
  v_who  text;
begin
  select w.club_id into v_club from public.weeks w where w.id = p_week_id;
  if v_club is null or not exists (
       select 1 from public.club_members m
        where m.club_id = v_club and m.user_id = v_uid and m.status = 'active')
     or not exists (
       select 1 from public.weekly_moods
        where week_id = p_week_id and user_id = p_author_id
          and (is_visible or user_id = v_uid)) then
    raise exception 'Mood not found' using errcode = '42501';
  end if;
  if char_length(v_body) not between 1 and 500 then
    raise exception 'Write 1 to 500 characters' using errcode = 'P0001';
  end if;

  insert into public.mood_replies (week_id, author_id, user_id, body)
  values (p_week_id, p_author_id, v_uid, v_body)
  returning * into v_row;

  -- Tell the mood's owner; when the owner answers, tell the others who commented.
  if p_author_id = v_uid then
    select array_agg(distinct r.user_id) into v_to from public.mood_replies r
     where r.week_id = p_week_id and r.author_id = p_author_id and r.user_id <> v_uid;
  else
    v_to := array[p_author_id];
  end if;
  if coalesce(cardinality(v_to), 0) > 0 then
    v_who := coalesce(public.member_short_name(v_uid), 'Someone');
    perform public.enqueue_notifications(
      v_club, v_to, 'reaction',
      case when p_author_id = v_uid then v_who || ' replied about their mood'
           else v_who || ' commented on your mood' end,
      left(v_body, 140), '/?mood=' || p_author_id,
      'mood-reply:' || v_row.id);
  end if;
  return v_row;
end;
$$;

-- Your own comment, or any comment if you're an admin.
create function public.delete_mood_reply(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_row public.mood_replies;
  v_club uuid;
begin
  select * into v_row from public.mood_replies where id = p_id;
  select w.club_id into v_club from public.weeks w where w.id = v_row.week_id;
  if v_row.id is null or not (v_row.user_id = v_uid or coalesce(public.is_club_admin(v_club), false)) then
    raise exception 'Comment not found' using errcode = '42501';
  end if;
  delete from public.mood_replies where id = p_id;
end;
$$;

-- ---------------------------------------------------------------- chat wallpaper
alter table public.chat_channels add column wallpaper_path text check (char_length(wallpaper_path) <= 300);
grant select (wallpaper_path) on public.chat_channels to authenticated;

-- Anyone who can see the chat (private chats included) can set or remove its wallpaper.
create function public.set_channel_wallpaper(p_channel_id uuid, p_path text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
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
  update public.chat_channels set wallpaper_path = p_path where id = v_ch.id;
end;
$$;

-- ---------------------------------------------------------------- privileges
revoke all on function public.add_mood_reply(uuid, uuid, text) from public, anon;
revoke all on function public.delete_mood_reply(uuid) from public, anon;
revoke all on function public.set_channel_wallpaper(uuid, text) from public, anon;
revoke all on function public.weekly_moods_reset_likes() from public, anon, authenticated;
grant execute on function public.add_mood_reply(uuid, uuid, text) to authenticated;
grant execute on function public.delete_mood_reply(uuid) to authenticated;
grant execute on function public.set_channel_wallpaper(uuid, text) to authenticated;

-- ---------------------------------------------------------------- past events (admins)
-- Admins can add events that already happened (history and photos). Those don't notify
-- anyone or post in chat.
create or replace function public.create_event(p_club_id uuid, p_request_id uuid, p_category public.event_category,
  p_title text, p_description text, p_starts_at timestamptz, p_ends_at timestamptz, p_location text,
  p_external_url text, p_host_id uuid)
returns public.events
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_event public.events;
  v_past  boolean := p_starts_at < now() - interval '1 hour';
begin
  -- Idempotent retry: same request id → same event.
  select * into v_event from public.events where request_id = p_request_id;
  if v_event.id is not null then
    if v_event.created_by is distinct from v_uid then
      raise exception 'Duplicate request' using errcode = '42501';
    end if;
    return v_event;
  end if;

  if p_category = 'monthly_table' then
    raise exception 'Monthly Table events are no longer available' using errcode = 'P0001';
  end if;
  if not public.can_create_event(p_club_id, p_category, p_starts_at) then
    raise exception 'Only admins, or this week''s organizer, can create this event' using errcode = '42501';
  end if;
  if v_past and not coalesce(public.is_club_admin(p_club_id), false) then
    raise exception 'The event can''t start in the past' using errcode = 'P0001';
  end if;

  insert into public.events (club_id, request_id, week_start, category, title, description,
                             starts_at, ends_at, location, external_url, organizer_id, created_by)
  values (p_club_id, p_request_id, public.club_week_start(p_club_id, p_starts_at), p_category,
          btrim(p_title), coalesce(btrim(p_description), ''), p_starts_at, p_ends_at,
          coalesce(btrim(p_location), ''), nullif(btrim(p_external_url), ''), v_uid, v_uid)
  returning * into v_event;

  -- The organizer is attending by default.
  insert into public.event_attendance (event_id, user_id, rsvp) values (v_event.id, v_uid, 'attending');

  if not v_past then
    perform public.enqueue_notifications(
      p_club_id, public.event_audience(v_event), 'event_created',
      'New event: ' || v_event.title,
      public.format_event_when(v_event) || '. '
        || coalesce(public.member_short_name(v_uid) || ' is organizing. ', '')
        || 'Let everyone know if you''re coming.',
      '/events/' || v_event.id, 'event_created:' || v_event.id);
  end if;
  return v_event;
end;
$$;

-- No chat posts about events that already happened.
create or replace function public.events_chat_posts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payload jsonb := jsonb_build_object('url', '/events/' || new.id, 'event_id', new.id);
  v_past    boolean := new.starts_at < now() - interval '1 hour';
begin
  if tg_op = 'INSERT' then
    if not v_past then
      perform public.post_system_message(new.club_id, public.event_channel_slug(new.category),
        'New event: ' || new.title || ' · ' || public.format_event_when(new), v_payload);
    end if;
  elsif new.status = 'cancelled' and old.status <> 'cancelled' then
    if not v_past then
      perform public.post_system_message(new.club_id, public.event_channel_slug(new.category),
        'Cancelled: ' || new.title || coalesce(' (' || new.cancel_reason || ')', ''), v_payload);
    end if;
  elsif new.status = 'scheduled' and not v_past
        and (new.starts_at is distinct from old.starts_at or new.location is distinct from old.location) then
    perform public.post_system_message(new.club_id, public.event_channel_slug(new.category),
      'Changed: ' || new.title || ' is now ' || public.format_event_when(new), v_payload);
  end if;
  return new;
end;
$$;

create or replace function public.update_event(p_event_id uuid, p_category event_category, p_title text, p_description text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_location text, p_external_url text, p_host_id uuid)
 RETURNS events
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
declare
  v_old public.events;
  v_new public.events;
begin
  select * into v_old from public.events where id = p_event_id for update;
  if v_old.id is null or not public.can_manage_event(v_old) then
    raise exception 'You can''t edit this event' using errcode = '42501';
  end if;
  if v_old.status = 'cancelled' then
    raise exception 'This event was cancelled' using errcode = 'P0001';
  end if;
  if p_category = 'monthly_table' then
    raise exception 'Monthly Table events are no longer available' using errcode = 'P0001';
  end if;
  if not public.is_club_admin(v_old.club_id)
     and public.club_week_start(v_old.club_id, p_starts_at) <> v_old.week_start
     and not public.can_create_event(v_old.club_id, p_category, p_starts_at) then
    raise exception 'You can only move the event within your organizing week' using errcode = '42501';
  end if;

  update public.events set
    category     = p_category,
    week_start   = public.club_week_start(club_id, p_starts_at),
    title        = btrim(p_title),
    description  = coalesce(btrim(p_description), ''),
    starts_at    = p_starts_at,
    ends_at      = p_ends_at,
    location     = coalesce(btrim(p_location), ''),
    external_url = nullif(btrim(p_external_url), '')
  where id = p_event_id
  returning * into v_new;

  -- Only changes that affect plans are worth a notification.
  -- Fixing the details of an event that already happened tells nobody.
  if v_new.starts_at >= now() - interval '1 hour' and (v_new.starts_at is distinct from v_old.starts_at
     or v_new.ends_at is distinct from v_old.ends_at
     or v_new.location is distinct from v_old.location) then
    perform public.enqueue_notifications(
      v_new.club_id, public.event_audience(v_new), 'event_updated',
      'Event changed: ' || v_new.title,
      'Now: ' || public.format_event_when(v_new) || '.',
      '/events/' || v_new.id, 'event_updated:' || v_new.id || ':' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISSUS'));
  end if;
  return v_new;
end;
$$;
