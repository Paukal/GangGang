-- Chat pushes on every message (2026-12-18).
-- Before: at most one push per channel every 3 minutes, and none if you had read the
-- channel in the last 2 minutes, so active chats went quiet. Now every message pushes,
-- except to people who read the channel in the last 30 seconds (they're looking at it).
-- On the phone each channel keeps one notification that is replaced and re-alerts
-- (tag + renotify in dispatch-push).
-- Also: send_test_push() lets someone check that push reaches their devices.

create or replace function public.chat_enqueue_push()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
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
         v_sender || ' in ' || v_channel.name, left(new.body, 200), '/chat/' || v_channel.slug
  from public.club_members m
  where m.club_id = new.club_id and m.status = 'active'
    and m.user_id is distinct from new.sender_id
    and public.wants_push(m.user_id, 'chat_message')
    and not exists (select 1 from public.chat_channel_members cm
                    where cm.channel_id = new.channel_id and cm.user_id = m.user_id and cm.muted)
    and not exists (select 1 from public.chat_read_states rs
                    where rs.channel_id = new.channel_id and rs.user_id = m.user_id
                      and rs.last_read_at >= now() - interval '30 seconds')
  on conflict do nothing;
  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- RPC: send a test push to all of the caller's devices
-- -----------------------------------------------------------------------------
create function public.send_test_push()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_club uuid;
  v_note uuid;
begin
  select club_id into v_club from public.club_members
   where user_id = v_uid and status in ('active', 'paused')
   order by created_at limit 1;
  if v_club is null then
    raise exception 'Only club members can do this' using errcode = '42501';
  end if;
  if not exists (select 1 from public.push_subscriptions where user_id = v_uid) then
    raise exception 'Turn on notifications on this device first' using errcode = 'P0001';
  end if;
  -- One test per 10 seconds is plenty.
  if exists (select 1 from public.notifications
             where user_id = v_uid and dedupe_key like 'test:%'
               and created_at > now() - interval '10 seconds') then
    raise exception 'Wait a few seconds before sending another test' using errcode = 'P0001';
  end if;

  -- Stored already read so it doesn't add to the bell; pushed even if announcement
  -- pushes are switched off.
  insert into public.notifications (club_id, user_id, category, title, body, url, dedupe_key, read_at)
  values (v_club, v_uid, 'announcement', 'Test notification',
          'Notifications work on this device.', '/settings',
          'test:' || extract(epoch from clock_timestamp())::text, now())
  returning id into v_note;
  if v_note is not null then
    insert into public.notification_deliveries (club_id, user_id, notification_id, collapse_key, title, body, url)
    values (v_club, v_uid, v_note, 'test', 'Test notification', 'Notifications work on this device.', '/settings')
    on conflict do nothing;
  end if;
end;
$$;

revoke execute on function public.send_test_push() from public, anon, authenticated;
grant execute on function public.send_test_push() to authenticated;
