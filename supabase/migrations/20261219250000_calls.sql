-- Voice and video calls (2026-12-19).
--
-- Calls run browser-to-browser (WebRTC). The database keeps who is in which call and rings
-- people; offers, answers and network candidates go over the private Realtime topic
-- `call:<id>`. A call belongs to a chat: private chats ring the other person, channels get
-- a group call (up to 8 people; the app turns video off above 4). One active call per chat.
-- Participants send a heartbeat; a minute job drops silent ones and ends empty calls.
-- When a call ends, a short note goes into the chat ("Missed call", "Video call · 4 min").

-- 1. Tables -----------------------------------------------------------------------------------

create table public.calls (
  id          uuid primary key default gen_random_uuid(),
  club_id     uuid not null references public.clubs (id) on delete cascade,
  channel_id  uuid not null references public.chat_channels (id) on delete cascade,
  started_by  uuid references public.profiles (id) on delete set null,
  video       boolean not null default false,
  answered_at timestamptz,
  ended_at    timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create unique index calls_one_active_idx on public.calls (channel_id) where ended_at is null;
create index calls_club_idx on public.calls (club_id);
create index calls_started_by_idx on public.calls (started_by);
create trigger calls_updated_at before update on public.calls
  for each row execute function public.set_updated_at();

create table public.call_participants (
  call_id      uuid not null references public.calls (id) on delete cascade,
  user_id      uuid not null references public.profiles (id) on delete cascade,
  club_id      uuid not null references public.clubs (id) on delete cascade,
  joined_at    timestamptz not null default now(),
  heartbeat_at timestamptz not null default now(),
  left_at      timestamptz,
  declined     boolean not null default false,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (call_id, user_id)
);
create index call_participants_user_idx on public.call_participants (user_id);
create index call_participants_club_idx on public.call_participants (club_id);
create trigger call_participants_updated_at before update on public.call_participants
  for each row execute function public.set_updated_at();

alter table public.calls enable row level security;
alter table public.call_participants enable row level security;

-- Read: whoever can see the chat. All writes go through the functions below.
create policy "calls: chat members read" on public.calls
  for select to authenticated using (public.can_see_channel(channel_id));
create policy "calls: no direct insert" on public.calls for insert to authenticated with check (false);
create policy "calls: no direct update" on public.calls for update to authenticated using (false);
create policy "calls: no direct delete" on public.calls for delete to authenticated using (false);

create policy "call participants: chat members read" on public.call_participants
  for select to authenticated
  using (exists (select 1 from public.calls c where c.id = call_id and public.can_see_channel(c.channel_id)));
create policy "call participants: no direct insert" on public.call_participants
  for insert to authenticated with check (false);
create policy "call participants: no direct update" on public.call_participants
  for update to authenticated using (false);
create policy "call participants: no direct delete" on public.call_participants
  for delete to authenticated using (false);

grant select on public.calls, public.call_participants to authenticated;

alter publication supabase_realtime add table public.calls;
alter publication supabase_realtime add table public.call_participants;

-- 2. Notification category --------------------------------------------------------------------

alter table public.notifications drop constraint notifications_category_check;
alter table public.notifications add constraint notifications_category_check check (category = any (array[
  'availability_open', 'availability_reminder', 'organizer_assigned', 'organizer_summary',
  'organizer_replacement', 'event_created', 'event_updated', 'event_cancelled', 'event_reminder',
  'monthly_table_reminder', 'chat_message', 'announcement', 'poll', 'reaction', 'mention', 'photo',
  'poll_reminder', 'celebration', 'missed_messages', 'call']));
alter table public.notification_preferences drop constraint notification_preferences_category_check;
alter table public.notification_preferences add constraint notification_preferences_category_check check (category = any (array[
  'availability_open', 'availability_reminder', 'organizer_assigned', 'organizer_summary',
  'organizer_replacement', 'event_created', 'event_updated', 'event_cancelled', 'event_reminder',
  'monthly_table_reminder', 'chat_message', 'announcement', 'poll', 'reaction', 'mention', 'photo',
  'poll_reminder', 'celebration', 'missed_messages', 'call']));

-- 3. Ending a call ----------------------------------------------------------------------------

-- Ends the call when nobody is left (or, in a private chat, when one side hangs up or declines,
-- or nobody answered within a minute). Posts the note into the chat. Safe to call repeatedly.
create function public.settle_call(p_call_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_call    public.calls;
  v_chan    public.chat_channels;
  v_active  int;
  v_declined boolean;
  v_end     boolean := false;
  v_mins    int;
  v_body    text;
begin
  select * into v_call from public.calls where id = p_call_id for update;
  if v_call.id is null or v_call.ended_at is not null then
    return;
  end if;
  select * into v_chan from public.chat_channels where id = v_call.channel_id;

  select count(*) into v_active from public.call_participants
  where call_id = p_call_id and left_at is null and heartbeat_at > now() - interval '60 seconds';
  select exists (select 1 from public.call_participants where call_id = p_call_id and declined)
    into v_declined;

  if v_active = 0 then
    v_end := true;
  elsif v_chan.kind = 'direct' and (v_declined or (v_call.answered_at is not null and v_active < 2)) then
    v_end := true;
  elsif v_call.answered_at is null and v_call.created_at < now() - interval '60 seconds' then
    v_end := true;
  end if;
  if not v_end then
    return;
  end if;

  update public.calls set ended_at = now() where id = p_call_id;
  update public.call_participants set left_at = now() where call_id = p_call_id and left_at is null;

  if v_call.answered_at is null then
    v_body := case when v_declined then '📞 Call declined' else '📞 Missed call' end;
    -- Private chat: the person who was called gets a "Missed call" in place of the ringing one.
    if v_chan.kind = 'direct' and not v_declined then
      perform public.enqueue_notifications(
        v_call.club_id,
        array(select u from unnest(public.channel_audience(v_call.channel_id)) as u
               where u is distinct from v_call.started_by),
        'call',
        'Missed call from ' || coalesce(public.member_short_name(v_call.started_by), 'a member'),
        case when v_call.video then 'Video call' else 'Voice call' end,
        '/chat/' || v_chan.slug,
        'call-missed:' || p_call_id);
    end if;
  else
    v_mins := greatest(1, round(extract(epoch from now() - v_call.answered_at) / 60)::int);
    v_body := case when v_call.video then '🎥 Video call · ' else '📞 Call · ' end
              || v_mins || ' min';
  end if;
  insert into public.chat_messages (channel_id, club_id, kind, body, payload)
  values (v_call.channel_id, v_call.club_id, 'system', v_body,
          jsonb_build_object('call_id', p_call_id, 'video', v_call.video));
end;
$$;

-- 4. Client calls -----------------------------------------------------------------------------

-- Starts a call in a chat, or returns the call already running there (then just join it).
create function public.start_call(p_channel_id uuid, p_video boolean default false)
returns public.calls
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_chan public.chat_channels;
  v_call public.calls;
  v_name text;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  select * into v_chan from public.chat_channels where id = p_channel_id;
  if v_chan.id is null or not coalesce(public.can_see_channel(v_chan.id), false) then
    raise exception 'Chat not found' using errcode = 'P0002';
  end if;
  if v_chan.is_archived then
    raise exception 'This chat is archived' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.club_members m
                 where m.club_id = v_chan.club_id and m.user_id = v_uid and m.status = 'active') then
    raise exception 'Only active members can call' using errcode = '42501';
  end if;

  -- Drop silent calls first so a crashed call doesn't block a new one.
  perform public.settle_call(c.id) from public.calls c
  where c.channel_id = p_channel_id and c.ended_at is null;
  select * into v_call from public.calls where channel_id = p_channel_id and ended_at is null;
  if v_call.id is not null then
    return v_call;
  end if;

  insert into public.calls (club_id, channel_id, started_by, video)
  values (v_chan.club_id, p_channel_id, v_uid, coalesce(p_video, false))
  returning * into v_call;
  insert into public.call_participants (call_id, user_id, club_id)
  values (v_call.id, v_uid, v_call.club_id);

  v_name := coalesce(public.member_short_name(v_uid), 'A member');
  perform public.enqueue_notifications(
    v_call.club_id,
    array(select u from unnest(public.channel_audience(p_channel_id)) as u where u <> v_uid),
    'call',
    case when v_chan.kind = 'direct' then '📞 ' || v_name || ' is calling'
         else '📞 ' || v_name || ' started a call in ' || v_chan.name end,
    case when v_call.video then 'Video call · tap to answer' else 'Voice call · tap to answer' end,
    '/chat/' || v_chan.slug || '?call=' || v_call.id,
    'call:' || v_call.id);
  return v_call;
end;
$$;

create function public.join_call(p_call_id uuid)
returns public.calls
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_call public.calls;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  select * into v_call from public.calls where id = p_call_id for update;
  if v_call.id is null or not coalesce(public.can_see_channel(v_call.channel_id), false) then
    raise exception 'Call not found' using errcode = 'P0002';
  end if;
  if v_call.ended_at is not null then
    raise exception 'This call has ended' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.club_members m
                 where m.club_id = v_call.club_id and m.user_id = v_uid and m.status = 'active') then
    raise exception 'Only active members can call' using errcode = '42501';
  end if;
  if (select count(*) from public.call_participants
      where call_id = p_call_id and left_at is null and user_id <> v_uid) >= 8 then
    raise exception 'This call is full (8 people)' using errcode = 'P0001';
  end if;

  insert into public.call_participants (call_id, user_id, club_id)
  values (p_call_id, v_uid, v_call.club_id)
  on conflict (call_id, user_id) do update
    set left_at = null, declined = false, heartbeat_at = now(), joined_at = now();
  if v_uid is distinct from v_call.started_by and v_call.answered_at is null then
    update public.calls set answered_at = now() where id = p_call_id returning * into v_call;
  end if;
  return v_call;
end;
$$;

-- Every ~20 s while in a call; a silent participant is dropped after a minute.
create function public.call_heartbeat(p_call_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  update public.call_participants set heartbeat_at = now()
  where call_id = p_call_id and user_id = v_uid and left_at is null;
  if not found then
    return false;
  end if;
  perform public.settle_call(p_call_id);
  return exists (select 1 from public.calls where id = p_call_id and ended_at is null);
end;
$$;

-- Hang up, or decline a call you were ringing for (p_decline).
create function public.leave_call(p_call_id uuid, p_decline boolean default false)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_call public.calls;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  select * into v_call from public.calls where id = p_call_id;
  if v_call.id is null or not coalesce(public.can_see_channel(v_call.channel_id), false) then
    raise exception 'Call not found' using errcode = 'P0002';
  end if;
  if v_call.ended_at is not null then
    return;
  end if;
  if coalesce(p_decline, false) then
    insert into public.call_participants (call_id, user_id, club_id, left_at, declined)
    values (p_call_id, v_uid, v_call.club_id, now(), true)
    on conflict (call_id, user_id) do update set left_at = now(), declined = true;
  else
    update public.call_participants set left_at = now()
    where call_id = p_call_id and user_id = v_uid and left_at is null;
  end if;
  perform public.settle_call(p_call_id);
end;
$$;

-- 5. Minute job: drop silent participants, end empty or unanswered calls -------------------------

create function public.sweep_calls()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  update public.call_participants p set left_at = p.heartbeat_at
  from public.calls c
  where c.id = p.call_id and c.ended_at is null and p.left_at is null
    and p.heartbeat_at < now() - interval '60 seconds';
  for v_id in select id from public.calls where ended_at is null loop
    perform public.settle_call(v_id);
  end loop;
end;
$$;

select cron.schedule('ganggang-calls', '* * * * *', 'select public.sweep_calls()');

-- 6. Realtime topic for connecting (offers, answers, network candidates) -----------------------

create function public.can_use_call_topic(p_topic text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.calls c
    where p_topic = 'call:' || c.id::text
      and c.ended_at is null
      and public.can_see_channel(c.channel_id)
  );
$$;

create policy "calls: chat members receive" on realtime.messages
  for select to authenticated
  using (realtime.messages.extension = 'broadcast' and public.can_use_call_topic((select realtime.topic())));
create policy "calls: chat members send" on realtime.messages
  for insert to authenticated
  with check (realtime.messages.extension = 'broadcast' and public.can_use_call_topic((select realtime.topic())));

-- 7. Privileges -------------------------------------------------------------------------------

revoke execute on function public.settle_call(uuid) from public, anon, authenticated;
revoke execute on function public.sweep_calls() from public, anon, authenticated;
revoke execute on function public.start_call(uuid, boolean) from public, anon;
revoke execute on function public.join_call(uuid) from public, anon;
revoke execute on function public.call_heartbeat(uuid) from public, anon;
revoke execute on function public.leave_call(uuid, boolean) from public, anon;
revoke execute on function public.can_use_call_topic(text) from public, anon;
grant execute on function public.start_call(uuid, boolean) to authenticated;
grant execute on function public.join_call(uuid) to authenticated;
grant execute on function public.call_heartbeat(uuid) to authenticated;
grant execute on function public.leave_call(uuid, boolean) to authenticated;
grant execute on function public.can_use_call_topic(text) to authenticated;
