-- Event photos: +5 points for adding a photo of an event you were at, within 48 hours of its end
-- (once per event; removed again if you delete all those photos). The morning after an event
-- (11:00), the organizer and the people who were there get a reminder to add photos.

alter table public.points_ledger drop constraint points_ledger_kind_check;
alter table public.points_ledger add constraint points_ledger_kind_check
  check (kind in ('attended', 'organized', 'failed', 'photo'));
create unique index points_ledger_auto_photo on public.points_ledger (event_id, user_id)
  where source = 'auto' and kind = 'photo';

-- Were they there: checked in, counted as attended, or the organizer.
create function public.was_at_event(p_event public.events, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_event.organizer_id = p_user_id
      or exists (select 1 from public.event_checkins c where c.event_id = p_event.id and c.user_id = p_user_id)
      or exists (select 1 from public.points_ledger l
                  where l.event_id = p_event.id and l.user_id = p_user_id and l.kind = 'attended' and l.delta > 0);
$$;

-- Gives the +5 once when everything holds (a photo in time, and they were there).
create function public.award_event_photo(p_event_id uuid, p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event public.events;
  v_id    uuid;
begin
  select * into v_event from public.events where id = p_event_id;
  if v_event.id is null or v_event.status = 'cancelled' then
    return;
  end if;
  if not exists (select 1 from public.event_photos p
                  where p.event_id = v_event.id and p.user_id = p_user_id
                    and p.created_at <= public.event_end(v_event) + interval '48 hours')
     or not public.was_at_event(v_event, p_user_id)
     or not exists (select 1 from public.club_members m
                     where m.club_id = v_event.club_id and m.user_id = p_user_id and m.status = 'active') then
    return;
  end if;
  insert into public.points_ledger (club_id, user_id, kind, delta, points, event_id, source, reason)
  values (v_event.club_id, p_user_id, 'photo', 1, 5, v_event.id, 'auto', left('Photos of ' || v_event.title, 200))
  on conflict (event_id, user_id) where source = 'auto' and kind = 'photo' do nothing
  returning id into v_id;
  if v_id is not null then
    perform public.enqueue_notifications(
      v_event.club_id, array[p_user_id], 'points', '+5 for photos of ' || v_event.title,
      coalesce(public.member_rank_text(v_event.club_id, p_user_id), ''),
      '/leaderboard', 'points_photo:' || v_event.id || ':' || p_user_id);
  end if;
end;
$$;

create function public.event_photos_points()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event public.events;
begin
  if tg_op = 'INSERT' then
    perform public.award_event_photo(new.event_id, new.user_id);
    return null;
  end if;
  -- Deleted: no photo in time left means no +5.
  select * into v_event from public.events where id = old.event_id;
  if v_event.id is not null and not exists (
       select 1 from public.event_photos p
        where p.event_id = old.event_id and p.user_id = old.user_id
          and p.created_at <= public.event_end(v_event) + interval '48 hours') then
    delete from public.points_ledger
     where event_id = old.event_id and user_id = old.user_id and kind = 'photo' and source = 'auto';
  end if;
  return null;
end;
$$;
create trigger event_photos_points after insert or delete on public.event_photos
  for each row execute function public.event_photos_points();

-- A photo added before the check-in or the attendance confirmation still counts once they arrive.
create function public.event_presence_photo_points()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_table_name = 'points_ledger' then
    -- Only a positive "attended" entry for an event (the photo +5 itself also lands here).
    if new.kind is distinct from 'attended' or new.delta <= 0 or new.event_id is null then
      return null;
    end if;
  end if;
  perform public.award_event_photo(new.event_id, new.user_id);
  return null;
end;
$$;
create trigger points_ledger_photo_points after insert on public.points_ledger
  for each row execute function public.event_presence_photo_points();
create trigger event_checkins_photo_points after insert on public.event_checkins
  for each row execute function public.event_presence_photo_points();

-- The morning after (11:00 club time), while the 48 hours last: "Add photos from Bowling".
create function public.run_photo_reminders(p_club_id uuid, p_now timestamptz default now())
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tz    text;
  v_event public.events;
  v_until timestamptz;
  v_users uuid[];
  v_sent  integer := 0;
begin
  select c.timezone into v_tz from public.clubs c where c.id = p_club_id;
  for v_event in
    select e.* from public.events e
     where e.club_id = p_club_id and e.status = 'scheduled'
       and public.event_end(e) + interval '48 hours' > p_now
       and ((public.event_end(e) at time zone v_tz)::date + 1 + time '11:00') at time zone v_tz <= p_now
  loop
    if not public.claim_job(p_club_id, 'photo_reminder', v_event.id::text) then
      continue;
    end if;
    v_until := public.event_end(v_event) + interval '48 hours';
    select coalesce(array_agg(m.user_id), '{}') into v_users
      from public.club_members m
     where m.club_id = p_club_id and m.status = 'active'
       and (m.user_id = v_event.organizer_id
            or exists (select 1 from public.event_checkins c where c.event_id = v_event.id and c.user_id = m.user_id)
            or exists (select 1 from public.event_attendance a
                        where a.event_id = v_event.id and a.user_id = m.user_id and a.rsvp = 'attending'))
       and not exists (select 1 from public.event_photos p where p.event_id = v_event.id and p.user_id = m.user_id);
    if cardinality(v_users) > 0 then
      perform public.enqueue_notifications(
        p_club_id, v_users, 'event_reminder', '📷 Add photos from ' || v_event.title,
        '+5 points if you add one by ' || to_char(v_until at time zone v_tz, 'Dy HH24:MI'),
        '/events/' || v_event.id, 'photo_reminder:' || v_event.id);
      v_sent := v_sent + 1;
    end if;
  end loop;
  return v_sent;
end;
$$;

-- Events already past their reminder time don't get one now.
insert into public.scheduled_job_runs (club_id, job_key, period_key)
select e.club_id, 'photo_reminder', e.id::text
  from public.events e join public.clubs c on c.id = e.club_id
 where ((public.event_end(e) at time zone c.timezone)::date + 1 + time '11:00') at time zone c.timezone <= now()
on conflict do nothing;

CREATE OR REPLACE FUNCTION public.run_scheduled_jobs(p_now timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
                                                       'chat', public.run_chat_jobs(v_club, p_now),
                                                       'offers', public.run_organizer_offer_jobs(v_club, p_now),
                                                       'volunteers', public.run_volunteer_jobs(v_club, p_now),
                                                       'scores', public.run_score_jobs(v_club, p_now),
                                                       'cleared', public.run_turn_clears(v_club, p_now),
                                                       'photo_reminders', public.run_photo_reminders(v_club, p_now)));
    exception when others then
      -- One club's failure must not block the others; its claims roll back and retry next tick.
      v_results := v_results || jsonb_build_object('club_id', v_club, 'error', sqlerrm);
      raise warning 'run_scheduled_jobs(%) failed: %', v_club, sqlerrm;
    end;
  end loop;
  return v_results;
end;
$function$;

revoke execute on function public.was_at_event(public.events, uuid) from public, anon, authenticated;
revoke execute on function public.award_event_photo(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.event_photos_points() from public, anon, authenticated;
revoke execute on function public.event_presence_photo_points() from public, anon, authenticated;
revoke execute on function public.run_photo_reminders(uuid, timestamptz) from public, anon, authenticated;
