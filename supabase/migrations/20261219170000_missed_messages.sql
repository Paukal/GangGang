-- Daily catch-up on missed messages (2026-12-19).
--
-- Push services drop a push if the phone can't be reached in time (we now ask them to keep it
-- 3 days, see dispatch-push). As a safety net, once a day at 18:00 (club time) everyone who
-- hasn't opened the app for 24 hours and has unread chats gets one push: "You missed 12
-- messages · In General, Meet and from Tomas". Muted, archived and hidden channels don't
-- count. Own switch in Notification settings (category 'missed_messages', push only).

-- 1. Category ---------------------------------------------------------------------------------

alter table public.notifications drop constraint notifications_category_check;
alter table public.notifications add constraint notifications_category_check check (category = any (array[
  'availability_open', 'availability_reminder', 'organizer_assigned', 'organizer_summary',
  'organizer_replacement', 'event_created', 'event_updated', 'event_cancelled', 'event_reminder',
  'monthly_table_reminder', 'chat_message', 'announcement', 'poll', 'reaction', 'mention', 'photo',
  'poll_reminder', 'celebration', 'missed_messages']));
alter table public.notification_preferences drop constraint notification_preferences_category_check;
alter table public.notification_preferences add constraint notification_preferences_category_check check (category = any (array[
  'availability_open', 'availability_reminder', 'organizer_assigned', 'organizer_summary',
  'organizer_replacement', 'event_created', 'event_updated', 'event_cancelled', 'event_reminder',
  'monthly_table_reminder', 'chat_message', 'announcement', 'poll', 'reaction', 'mention', 'photo',
  'poll_reminder', 'celebration', 'missed_messages']));

-- 2. The daily job ----------------------------------------------------------------------------

create function public.run_missed_messages(p_club_id uuid, p_now timestamptz)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tz    text;
  v_local timestamp;
  v_user  uuid;
  v_old   text[];
  v_total int;
  v_chats int;
  v_parts text[];
  v_body  text;
  v_sent  int := 0;
begin
  select c.timezone into v_tz from public.clubs c where c.id = p_club_id;
  v_local := p_now at time zone v_tz;
  if v_local::time < time '18:00'
     or not public.claim_job(p_club_id, 'missed_messages', v_local::date::text) then
    return 0;
  end if;

  for v_user in
    select m.user_id
    from public.club_members m join public.profiles p on p.id = m.user_id
    where m.club_id = p_club_id and m.status = 'active'
      and coalesce(p.last_seen_at, '-infinity'::timestamptz) < p_now - interval '24 hours'
      and public.wants_push(m.user_id, 'missed_messages')
  loop
    -- Unread counts exactly as that member's Chat tab shows them.
    v_old := public.act_as_user(v_user);
    with unread as (
      select (x ->> 'unread')::int as n, x ->> 'name' as name, x ->> 'kind' as kind,
             nullif(x ->> 'peer_id', '')::uuid as peer, x ->> 'name' as sort_name
      from jsonb_array_elements(public.chat_overview(p_club_id)) x
      where (x ->> 'unread')::int > 0
        and not coalesce((x ->> 'muted')::boolean, false)
        and not coalesce((x ->> 'is_archived')::boolean, false)
        and (x ->> 'visibility' = 'everyone' or coalesce((x ->> 'is_member')::boolean, false))
    )
    select coalesce(sum(n), 0)::int, count(*)::int,
           (select coalesce(array_agg(label order by n desc, sort_name), '{}') from (
              select n, sort_name,
                     case when kind = 'direct'
                          then 'from ' || coalesce(public.member_short_name(peer), 'someone')
                          else name end as label
              from unread order by n desc, sort_name limit 3) top)
      into v_total, v_chats, v_parts
      from unread;
    perform public.stop_acting(v_old);
    continue when v_total = 0;

    -- "In General, Meet and from Tomas" / "+2 more chats".
    v_body := case cardinality(v_parts)
                when 1 then v_parts[1]
                else array_to_string(v_parts[1:cardinality(v_parts) - 1], ', ')
                     || ' and ' || v_parts[cardinality(v_parts)] end;
    v_body := case when v_body like 'from %' then 'Messages ' || v_body else 'In ' || v_body end;
    if v_chats > 3 then
      v_body := v_body || ' · +' || (v_chats - 3) || case when v_chats - 3 = 1 then ' more chat' else ' more chats' end;
    end if;

    insert into public.notification_deliveries (club_id, user_id, collapse_key, title, body, url)
    values (p_club_id, v_user, 'missed',
            'You missed ' || v_total || case when v_total = 1 then ' message' else ' messages' end,
            left(v_body, 200), '/chat');
    v_sent := v_sent + 1;
  end loop;
  return v_sent;
end;
$$;

-- 3. Run it with the other scheduled jobs (every minute; it acts once a day) ------------------

create or replace function public.run_scheduled_jobs(p_now timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_club    uuid;
  v_results jsonb := '[]';
begin
  for v_club in select c.id from public.clubs c join public.club_settings s on s.club_id = c.id loop
    begin
      v_results := v_results || (public.run_club_jobs(v_club, p_now)
                                 || jsonb_build_object('events', public.run_event_jobs(v_club, p_now),
                                                       'reminders', public.run_reminder_jobs(v_club, p_now),
                                                       'missed', public.run_missed_messages(v_club, p_now),
                                                       'chat', public.run_chat_jobs(v_club, p_now)));
    exception when others then
      -- One club's failure must not block the others; its claims roll back and retry next tick.
      v_results := v_results || jsonb_build_object('club_id', v_club, 'error', sqlerrm);
      raise warning 'run_scheduled_jobs(%) failed: %', v_club, sqlerrm;
    end;
  end loop;
  return v_results;
end;
$$;

-- 4. Privileges -------------------------------------------------------------------------------

revoke execute on function public.run_missed_messages(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.run_scheduled_jobs(timestamptz) from public, anon, authenticated;
