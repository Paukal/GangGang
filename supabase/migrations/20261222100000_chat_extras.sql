-- Chat extras: Reply button on chat notifications, voice message plays, edit history and
-- scheduled messages.

-- 1. Chat notification buttons: 👍 and Reply (was 👍 and Mark read). --------------------------
create or replace function public.push_actions_for(p_delivery notification_deliveries)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
declare
  v_msg   public.chat_messages;
  v_note  public.notifications;
  v_event uuid;
  v_out   uuid;
  v_week  public.weeks;
begin
  if p_delivery.chat_message_id is not null then
    select * into v_msg from public.chat_messages where id = p_delivery.chat_message_id;
    if v_msg.id is null or v_msg.deleted_at is not null then
      return '[]';
    end if;
    return jsonb_build_array(
      jsonb_build_object('action', 'react', 'title', '👍',
                         'token', public.new_push_action(p_delivery.user_id, 'react', v_msg.id)),
      -- Opens the chat replying to this message, with the keyboard up.
      jsonb_build_object('action', 'reply', 'title', 'Reply',
                         'url', '/chat/' || (select c.slug from public.chat_channels c where c.id = v_msg.channel_id)
                                || '?reply=' || v_msg.id));
  end if;
  if p_delivery.notification_id is null then
    return '[]';
  end if;
  select * into v_note from public.notifications where id = p_delivery.notification_id;
  if v_note.category in ('event_created', 'event_updated', 'event_reminder') then
    v_event := (substring(v_note.url from '^/events/([0-9a-f-]{36})$'))::uuid;
    if v_event is not null and exists (select 1 from public.events e
                                        where e.id = v_event and e.status = 'scheduled' and e.starts_at > now()) then
      return jsonb_build_array(
        jsonb_build_object('action', 'going', 'title', 'Going',
                           'token', public.new_push_action(p_delivery.user_id, 'going', v_event)),
        jsonb_build_object('action', 'not_going', 'title', 'Can''t go',
                           'token', public.new_push_action(p_delivery.user_id, 'not_going', v_event)));
    end if;
  elsif v_note.category in ('availability_open', 'availability_reminder') then
    -- The week being asked about, and "Same as last week" if I answered last week.
    select w.* into v_week from public.weeks w
     where w.club_id = v_note.club_id and w.opens_at <= now() and now() < w.closes_at
     order by w.week_start limit 1;
    if v_week.id is not null and (
         select count(*) = 7 from public.weekly_availability r
           join public.weeks w on w.id = r.week_id
          where w.club_id = v_week.club_id and w.week_start = v_week.week_start - 7
            and r.user_id = p_delivery.user_id) then
      return jsonb_build_array(
        jsonb_build_object('action', 'repeat_week', 'title', 'Same as last week',
                           'token', public.new_push_action(p_delivery.user_id, 'repeat_week', v_week.id)),
        jsonb_build_object('action', 'open', 'title', 'Open',
                           'url', coalesce(v_note.url, '/availability')));
    end if;
    return jsonb_build_array(jsonb_build_object('action', 'open', 'title', 'Open',
                                                'url', coalesce(v_note.url, '/availability')));
  elsif v_note.category = 'spontaneous' then
    v_out := (substring(v_note.url from '^/\?out=([0-9a-f-]{36})$'))::uuid;
    if v_out is not null and exists (select 1 from public.out_statuses s
                                      where s.id = v_out and s.ended_at is null and s.until > now()
                                        and s.user_id <> p_delivery.user_id) then
      return jsonb_build_array(
        jsonb_build_object('action', 'coming', 'title', 'I''m coming',
                           'token', public.new_push_action(p_delivery.user_id, 'coming', v_out)),
        jsonb_build_object('action', 'cant', 'title', 'Can''t today',
                           'token', public.new_push_action(p_delivery.user_id, 'cant', v_out)));
    end if;
  end if;
  return '[]';
end;
$$;

-- 2. Voice messages: who has played them. ----------------------------------------------------
create table public.chat_voice_plays (
  message_id uuid not null references public.chat_messages (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  channel_id uuid not null references public.chat_channels (id) on delete cascade,
  club_id    uuid not null references public.clubs (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (message_id, user_id)
);
create index chat_voice_plays_channel_idx on public.chat_voice_plays (channel_id);
create trigger chat_voice_plays_updated_at before update on public.chat_voice_plays
  for each row execute function public.set_updated_at();
alter table public.chat_voice_plays enable row level security;
create policy chat_voice_plays_select on public.chat_voice_plays for select to authenticated
  using (public.can_see_channel(channel_id));
grant select on public.chat_voice_plays to authenticated;

create function public.mark_voice_played(p_message_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_msg public.chat_messages;
begin
  select * into v_msg from public.chat_messages where id = p_message_id;
  if v_msg.id is null or v_msg.deleted_at is not null
     or not coalesce(public.can_see_channel(v_msg.channel_id), false) then
    raise exception 'Message not found' using errcode = '42501';
  end if;
  if v_msg.sender_id = v_uid then
    return;
  end if;
  insert into public.chat_voice_plays (message_id, user_id, channel_id, club_id)
  values (v_msg.id, v_uid, v_msg.channel_id, v_msg.club_id)
  on conflict do nothing;
end;
$$;

-- 3. Edit history: the text before each edit. --------------------------------------------------
create table public.chat_message_edits (
  id         uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.chat_messages (id) on delete cascade,
  channel_id uuid not null references public.chat_channels (id) on delete cascade,
  club_id    uuid not null references public.clubs (id) on delete cascade,
  body       text not null,
  edited_at  timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index chat_message_edits_message_idx on public.chat_message_edits (message_id, edited_at);
create trigger chat_message_edits_updated_at before update on public.chat_message_edits
  for each row execute function public.set_updated_at();
alter table public.chat_message_edits enable row level security;
create policy chat_message_edits_select on public.chat_message_edits for select to authenticated
  using (public.can_see_channel(channel_id));
grant select on public.chat_message_edits to authenticated;

-- Keeps the old text when a message is edited; forgets it all when the message is deleted.
create function public.chat_messages_keep_edit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.deleted_at is not null and old.deleted_at is null then
    delete from public.chat_message_edits where message_id = new.id;
  elsif new.deleted_at is null and new.edited_at is not null
        and new.body is distinct from old.body then
    insert into public.chat_message_edits (message_id, channel_id, club_id, body, edited_at)
    values (new.id, new.channel_id, new.club_id, old.body, coalesce(new.edited_at, now()));
  end if;
  return null;
end;
$$;
create trigger chat_messages_keep_edit after update of body, deleted_at on public.chat_messages
  for each row execute function public.chat_messages_keep_edit();

-- 4. Scheduled messages: written now, sent later (checked every minute). ---------------------
create table public.chat_scheduled_messages (
  id         uuid primary key default gen_random_uuid(),
  club_id    uuid not null references public.clubs (id) on delete cascade,
  channel_id uuid not null references public.chat_channels (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  body       text not null check (char_length(body) between 1 and 4000),
  mentions   uuid[] not null default '{}',
  send_at    timestamptz not null,
  status     text not null default 'pending' check (status in ('pending', 'sent', 'failed', 'cancelled')),
  error      text,
  message_id uuid references public.chat_messages (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index chat_scheduled_due_idx on public.chat_scheduled_messages (send_at) where status = 'pending';
create trigger chat_scheduled_messages_updated_at before update on public.chat_scheduled_messages
  for each row execute function public.set_updated_at();
alter table public.chat_scheduled_messages enable row level security;
create policy chat_scheduled_select on public.chat_scheduled_messages for select to authenticated
  using (user_id = (select auth.uid()));
grant select on public.chat_scheduled_messages to authenticated;

create function public.schedule_message(p_channel_id uuid, p_body text, p_send_at timestamptz,
                                        p_mentions uuid[] default '{}')
returns public.chat_scheduled_messages
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_ch   public.chat_channels;
  v_row  public.chat_scheduled_messages;
  v_body text := btrim(coalesce(p_body, ''));
begin
  select * into v_ch from public.chat_channels where id = p_channel_id;
  if v_ch.id is null or not coalesce(public.can_see_channel(p_channel_id), false) then
    raise exception 'Channel not found' using errcode = '42501';
  end if;
  if char_length(v_body) = 0 then
    raise exception 'Message is empty' using errcode = 'P0001';
  end if;
  if p_send_at is null or p_send_at < now() + interval '1 minute' then
    raise exception 'Pick a time at least a minute from now' using errcode = 'P0001';
  end if;
  if p_send_at > now() + interval '30 days' then
    raise exception 'You can schedule up to 30 days ahead' using errcode = 'P0001';
  end if;
  if (select count(*) from public.chat_scheduled_messages
       where user_id = v_uid and status = 'pending') >= 20 then
    raise exception 'You already have 20 scheduled messages' using errcode = 'P0001';
  end if;
  insert into public.chat_scheduled_messages (club_id, channel_id, user_id, body, mentions, send_at)
  values (v_ch.club_id, p_channel_id, v_uid, v_body, coalesce(p_mentions, '{}'), p_send_at)
  returning * into v_row;
  return v_row;
end;
$$;

create function public.cancel_scheduled_message(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.chat_scheduled_messages set status = 'cancelled'
   where id = p_id and user_id = (select auth.uid()) and status = 'pending';
  if not found then
    raise exception 'Scheduled message not found' using errcode = 'P0001';
  end if;
end;
$$;

-- Sends what's due, as its author (same checks and notifications as sending it yourself).
create function public.send_scheduled_messages(p_now timestamptz default now())
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row  public.chat_scheduled_messages;
  v_msg  public.chat_messages;
  v_sent int := 0;
begin
  for v_row in
    select * from public.chat_scheduled_messages
     where status = 'pending' and send_at <= p_now
     order by send_at
     limit 200
     for update skip locked
  loop
    begin
      perform set_config('request.jwt.claims',
                         json_build_object('sub', v_row.user_id, 'role', 'authenticated')::text, true);
      v_msg := public.send_message(v_row.channel_id, v_row.body, null, '[]', v_row.mentions);
      update public.chat_scheduled_messages set status = 'sent', message_id = v_msg.id where id = v_row.id;
      v_sent := v_sent + 1;
    exception when others then
      update public.chat_scheduled_messages set status = 'failed', error = left(sqlerrm, 300)
       where id = v_row.id;
    end;
  end loop;
  perform set_config('request.jwt.claims', '', true);
  return v_sent;
end;
$$;
select cron.schedule('ganggang-scheduled-messages', '* * * * *', 'select public.send_scheduled_messages()');

-- 5. Privileges ----------------------------------------------------------------------------------
revoke all on function public.push_actions_for(public.notification_deliveries) from public, anon, authenticated;
revoke all on function public.chat_messages_keep_edit() from public, anon, authenticated;
revoke all on function public.send_scheduled_messages(timestamptz) from public, anon, authenticated;
revoke all on function public.mark_voice_played(uuid) from public, anon;
revoke all on function public.schedule_message(uuid, text, timestamptz, uuid[]) from public, anon;
revoke all on function public.cancel_scheduled_message(uuid) from public, anon;
grant execute on function public.mark_voice_played(uuid) to authenticated;
grant execute on function public.schedule_message(uuid, text, timestamptz, uuid[]) to authenticated;
grant execute on function public.cancel_scheduled_message(uuid) to authenticated;
