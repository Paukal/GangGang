-- "I'm out" / "I'm free" (2026-12-20): spontaneous plans.
-- A member posts a short status for 1 h, 2 h, 4 h or tonight (until 04:00), optionally with a
-- photo. Everyone in the club gets a "Spontaneous plans" push (rate-limited per person), it's
-- posted in the Meet chat (with the photo; no second, ordinary chat push), and others answer
-- "I'm coming" (the poster is told) or "Can't today". One active status per person per club.
-- Statuses end on their own (until) or when the poster ends them; nothing needs a cron job.

-- 1. Tables -------------------------------------------------------------------------------------

create table public.out_statuses (
  id              uuid primary key default gen_random_uuid(),
  club_id         uuid not null references public.clubs (id) on delete cascade,
  user_id         uuid not null references public.profiles (id) on delete cascade,
  mode            text not null check (mode in ('out', 'free')),
  note            text not null default '' check (char_length(note) <= 140),
  photo           jsonb,
  until           timestamptz not null,
  ended_at        timestamptz,
  pushed          boolean not null default false,
  chat_message_id uuid references public.chat_messages (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index out_statuses_club_idx on public.out_statuses (club_id, until desc);
create index out_statuses_user_idx on public.out_statuses (user_id, created_at desc);
create trigger out_statuses_updated_at before update on public.out_statuses
  for each row execute function public.set_updated_at();

create table public.out_responses (
  status_id  uuid not null references public.out_statuses (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  answer     text not null check (answer in ('coming', 'cant')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (status_id, user_id)
);
create index out_responses_user_idx on public.out_responses (user_id);
create trigger out_responses_updated_at before update on public.out_responses
  for each row execute function public.set_updated_at();

alter table public.out_statuses enable row level security;
alter table public.out_responses enable row level security;
grant select on public.out_statuses, public.out_responses to authenticated;
-- Writes go through the functions below (no insert/update/delete grants or policies).
create policy "club members read statuses" on public.out_statuses
  for select to authenticated using (public.is_club_member(club_id));
create policy "club members read status answers" on public.out_responses
  for select to authenticated
  using (exists (select 1 from public.out_statuses s
                 where s.id = status_id and public.is_club_member(s.club_id)));

alter publication supabase_realtime add table public.out_statuses, public.out_responses;

-- 2. Notification category ----------------------------------------------------------------------

alter table public.notifications drop constraint notifications_category_check;
alter table public.notifications add constraint notifications_category_check check (category = any (array[
  'availability_open', 'availability_reminder', 'organizer_assigned', 'organizer_summary',
  'organizer_replacement', 'event_created', 'event_updated', 'event_cancelled', 'event_reminder',
  'monthly_table_reminder', 'chat_message', 'announcement', 'poll', 'reaction', 'mention', 'photo',
  'poll_reminder', 'celebration', 'missed_messages', 'call', 'spontaneous']));
alter table public.notification_preferences drop constraint notification_preferences_category_check;
alter table public.notification_preferences add constraint notification_preferences_category_check check (category = any (array[
  'availability_open', 'availability_reminder', 'organizer_assigned', 'organizer_summary',
  'organizer_replacement', 'event_created', 'event_updated', 'event_cancelled', 'event_reminder',
  'monthly_table_reminder', 'chat_message', 'announcement', 'poll', 'reaction', 'mention', 'photo',
  'poll_reminder', 'celebration', 'missed_messages', 'call', 'spontaneous']));

-- 3. The Meet post doesn't also send the ordinary chat push ------------------------------------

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
  -- "I'm out" / "I'm free" posts: everyone already gets the spontaneous push.
  if coalesce(current_setting('gg.out_status', true), '') = 'on' then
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

-- 4. Functions ----------------------------------------------------------------------------------

-- Post a status. p_minutes: 60, 120 or 240; 0 = tonight (until 04:00 club time).
-- p_photo: one photo already uploaded to my folder in the Meet chat (checked by send_message).
create function public.start_out(p_club_id uuid, p_mode text, p_note text, p_minutes int,
                                 p_photo jsonb default null)
returns public.out_statuses
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_tz      text;
  v_until   timestamptz;
  v_note    text := left(btrim(coalesce(p_note, '')), 140);
  v_row     public.out_statuses;
  v_meet    public.chat_channels;
  v_msg     public.chat_messages;
  v_name    text;
  v_time    text;
  v_push    boolean;
  v_icon    text;
begin
  if not exists (select 1 from public.club_members m
                 where m.club_id = p_club_id and m.user_id = v_uid and m.status = 'active') then
    raise exception 'Not a member of this club' using errcode = '42501';
  end if;
  if p_mode is null or p_mode not in ('out', 'free') then
    raise exception 'Choose "I''m out" or "I''m free"' using errcode = 'P0001';
  end if;
  select c.timezone into v_tz from public.clubs c where c.id = p_club_id;
  if p_minutes in (60, 120, 240) then
    v_until := now() + make_interval(mins => p_minutes);
  elsif p_minutes = 0 then
    -- Tonight: until 04:00 club time (the coming one).
    v_until := ((date_trunc('day', now() at time zone v_tz) + interval '4 hours'
                 + case when (now() at time zone v_tz)::time >= time '04:00' then interval '1 day'
                        else interval '0' end) at time zone v_tz);
  else
    raise exception 'Choose 1 h, 2 h, 4 h or tonight' using errcode = 'P0001';
  end if;
  if p_photo is not null and jsonb_typeof(p_photo) <> 'object' then
    raise exception 'One photo' using errcode = 'P0001';
  end if;

  -- One active status each: a new one replaces the old.
  update public.out_statuses set ended_at = now()
   where club_id = p_club_id and user_id = v_uid and ended_at is null and until > now();

  -- At most one push per person every 2 hours.
  v_push := not exists (select 1 from public.out_statuses s
                        where s.user_id = v_uid and s.club_id = p_club_id and s.pushed
                          and s.created_at > now() - interval '2 hours');

  insert into public.out_statuses (club_id, user_id, mode, note, until, pushed)
  values (p_club_id, v_uid, p_mode, v_note, v_until, v_push)
  returning * into v_row;

  v_name := coalesce(public.member_short_name(v_uid), 'Someone');
  v_time := case when p_minutes = 0 then 'tonight'
                 else 'until ' || to_char(v_until at time zone v_tz, 'HH24:MI') end;
  v_icon := case when p_mode = 'out' then '🍻' else '🙋' end;

  -- Post it in Meet (General if there's no Meet), with the photo; send_message checks the photo.
  select * into v_meet from public.chat_channels c
   where c.club_id = p_club_id and c.slug in ('weekly', 'general') and not c.is_archived
   order by (c.slug = 'weekly') desc limit 1;
  if v_meet.id is not null then
    perform set_config('gg.out_status', 'on', true);
    v_msg := public.send_message(
      v_meet.id,
      v_icon || ' ' || case when p_mode = 'out' then 'I''m out' else 'I''m free' end
        || case when v_note <> '' then ': ' || v_note else '' end
        || ' · ' || v_time || '. ' || case when p_mode = 'out' then 'Join me!' else 'Who''s in?' end,
      null,
      case when p_photo is null then '[]'::jsonb else jsonb_build_array(p_photo) end);
    perform set_config('gg.out_status', 'off', true);
    update public.out_statuses
       set chat_message_id = v_msg.id,
           photo = case when jsonb_array_length(v_msg.photos) > 0 then v_msg.photos -> 0 end
     where id = v_row.id
     returning * into v_row;
  elsif p_photo is not null then
    raise exception 'No chat to post the photo in' using errcode = 'P0001';
  end if;

  if v_push then
    perform public.enqueue_notifications(
      p_club_id,
      array(select u from unnest(public.active_member_ids(p_club_id)) as u where u <> v_uid),
      'spontaneous',
      v_icon || ' ' || v_name || case when p_mode = 'out' then ' is out' else ' is free' end
        || case when v_note <> '' then ': ' || v_note else '' end,
      initcap(left(v_time, 1)) || substr(v_time, 2) || '. Tap to join.',
      '/?out=' || v_row.id, 'out:' || v_row.id);
  end if;
  return v_row;
end;
$$;

-- End my status early.
create function public.end_out(p_status_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.out_statuses set ended_at = now()
   where id = p_status_id and user_id = (select auth.uid()) and ended_at is null;
  if not found then
    raise exception 'Status not found' using errcode = '42501';
  end if;
end;
$$;

-- Answer someone's status: 'coming', 'cant', or null to take the answer back.
create function public.respond_out(p_status_id uuid, p_answer text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_s   public.out_statuses;
  v_was text;
begin
  select * into v_s from public.out_statuses where id = p_status_id;
  if v_s.id is null or not exists (select 1 from public.club_members m
                                   where m.club_id = v_s.club_id and m.user_id = v_uid and m.status = 'active') then
    raise exception 'Status not found' using errcode = '42501';
  end if;
  if v_s.user_id = v_uid then
    raise exception 'That''s your own status' using errcode = 'P0001';
  end if;
  if v_s.ended_at is not null or v_s.until <= now() then
    raise exception 'This has ended' using errcode = 'P0001';
  end if;
  if p_answer is null then
    delete from public.out_responses where status_id = p_status_id and user_id = v_uid;
    return;
  end if;
  if p_answer not in ('coming', 'cant') then
    raise exception 'Answer "coming" or "cant"' using errcode = 'P0001';
  end if;
  select answer into v_was from public.out_responses where status_id = p_status_id and user_id = v_uid;
  insert into public.out_responses (status_id, user_id, answer) values (p_status_id, v_uid, p_answer)
  on conflict (status_id, user_id) do update set answer = excluded.answer;
  if p_answer = 'coming' and v_was is distinct from 'coming' then
    perform public.enqueue_notifications(
      v_s.club_id, array[v_s.user_id], 'spontaneous',
      '🙌 ' || coalesce(public.member_short_name(v_uid), 'Someone') || ' is coming',
      case when v_s.note <> '' then v_s.note else 'To join you' end,
      '/?out=' || v_s.id, 'out-coming:' || v_s.id || ':' || v_uid);
  end if;
end;
$$;

-- Privileges -------------------------------------------------------------------------------------

revoke execute on function public.chat_enqueue_push() from public, anon, authenticated;
revoke execute on function public.start_out(uuid, text, text, int, jsonb) from public, anon;
grant execute on function public.start_out(uuid, text, text, int, jsonb) to authenticated;
revoke execute on function public.end_out(uuid) from public, anon;
grant execute on function public.end_out(uuid) to authenticated;
revoke execute on function public.respond_out(uuid, text) from public, anon;
grant execute on function public.respond_out(uuid, text) to authenticated;
