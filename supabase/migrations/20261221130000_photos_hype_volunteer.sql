-- Event photos, tournaments, the hype meter, and "Volunteer to organize".
--
-- * New event type: tournament / competition.
-- * Photos on events (any member, once the event has started): table event_photos + bucket
--   event-photos, files at <club>/<event>/<user>/<file>.
-- * Hype meter on "I'm out / I'm free", like the drunk-o-meter (its own random club emoji).
-- * Members falling behind on points are nudged on Monday at 10:00 to volunteer. "Volunteer to
--   organize" asks this week's organizer in a private chat; they approve or decline there.

-- 1. Tournament ----------------------------------------------------------------------------------

alter type public.event_category add value if not exists 'tournament';

-- 2. Event photos ---------------------------------------------------------------------------------

create table public.event_photos (
  id         uuid primary key default gen_random_uuid(),
  club_id    uuid not null references public.clubs (id) on delete cascade,
  event_id   uuid not null references public.events (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  path       text not null unique check (char_length(path) <= 300),
  w          int check (w between 1 and 10000),
  h          int check (h between 1 and 10000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (split_part(path, '/', 1) = club_id::text and split_part(path, '/', 2) = event_id::text
         and split_part(path, '/', 3) = user_id::text)
);
create index event_photos_event_idx on public.event_photos (event_id, created_at);

create trigger event_photos_updated_at before update on public.event_photos
  for each row execute function public.set_updated_at();

-- Photos go on events of the same club that have started; at most 200 per event.
create function public.event_photos_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.events e
                  where e.id = new.event_id and e.club_id = new.club_id
                    and e.starts_at <= now() + interval '1 hour') then
    raise exception 'Photos can be added once the event has started' using errcode = 'P0001';
  end if;
  if (select count(*) from public.event_photos p where p.event_id = new.event_id) >= 200 then
    raise exception 'This event already has 200 photos' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create trigger event_photos_guard before insert on public.event_photos
  for each row execute function public.event_photos_guard();

alter table public.event_photos enable row level security;
create policy event_photos_select on public.event_photos for select to authenticated
  using (public.is_club_member(club_id));
create policy event_photos_insert on public.event_photos for insert to authenticated
  with check (user_id = (select auth.uid()) and public.is_club_member(club_id));
create policy event_photos_delete on public.event_photos for delete to authenticated
  using (user_id = (select auth.uid()) or public.is_club_admin(club_id));
grant select, delete on public.event_photos to authenticated;
grant insert (club_id, event_id, user_id, path, w, h) on public.event_photos to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('event-photos', 'event-photos', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

-- Storage: club members read; upload into your own folder of an event in your club.
create function public.can_access_event_photo(p_name text, p_write boolean)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_parts text[] := storage.foldername(p_name);
begin
  if coalesce(array_length(v_parts, 1), 0) < 3
     or v_parts[1] !~ '^[0-9a-f-]{36}$' or v_parts[2] !~ '^[0-9a-f-]{36}$' then
    return false;
  end if;
  if not coalesce(public.is_club_member(v_parts[1]::uuid), false)
     or not exists (select 1 from public.events e
                     where e.id = v_parts[2]::uuid and e.club_id = v_parts[1]::uuid) then
    return false;
  end if;
  return not p_write or v_parts[3] = (select auth.uid())::text;
end;
$$;

create policy "event photos: members read" on storage.objects for select to authenticated
  using (bucket_id = 'event-photos' and public.can_access_event_photo(name, false));
create policy "event photos: upload into own folder" on storage.objects for insert to authenticated
  with check (bucket_id = 'event-photos' and public.can_access_event_photo(name, true));
create policy "event photos: delete own or admin" on storage.objects for delete to authenticated
  using (bucket_id = 'event-photos'
         and ((storage.foldername(name))[3] = (select auth.uid())::text
              or ((storage.foldername(name))[1] ~ '^[0-9a-f-]{36}$'
                  and coalesce(public.is_club_admin(((storage.foldername(name))[1])::uuid), false))));

-- 3. Hype meter -----------------------------------------------------------------------------------

alter table public.out_statuses
  add column hype smallint check (hype between 0 and 100),
  add column hype_emoji text check (char_length(hype_emoji) <= 40);

drop function public.start_out(uuid, text, text, int, jsonb, smallint);

create function public.start_out(p_club_id uuid, p_mode text, p_note text, p_minutes integer, p_photo jsonb DEFAULT NULL::jsonb, p_tipsy smallint DEFAULT NULL::smallint, p_hype smallint DEFAULT NULL::smallint)
 RETURNS out_statuses
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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

  if p_tipsy is not null and (p_tipsy < 0 or p_tipsy > 100) then
    raise exception 'The drunk-o-meter goes from 0 to 100%%' using errcode = 'P0001';
  end if;
  if p_hype is not null and (p_hype < 0 or p_hype > 100) then
    raise exception 'The hype meter goes from 0 to 100%%' using errcode = 'P0001';
  end if;

  insert into public.out_statuses (club_id, user_id, mode, note, until, pushed, tipsy, tipsy_emoji, hype, hype_emoji)
  values (p_club_id, v_uid, p_mode, v_note, v_until, v_push, p_tipsy,
          case when p_tipsy is not null then
            (select ':' || e.name || ':' from public.club_emoji e
              where e.club_id = p_club_id order by random() limit 1) end,
          p_hype,
          case when p_hype is not null then
            (select ':' || e.name || ':' from public.club_emoji e
              where e.club_id = p_club_id order by random() limit 1) end)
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
        || ' · ' || v_time || '. ' || case when p_mode = 'out' then 'Join me!' else 'Who''s in?' end
        || case when p_tipsy is not null then ' (Drunk-o-meter: ' || p_tipsy || '%)' else '' end
        || case when p_hype is not null then ' (Hype meter: ' || p_hype || '%)' else '' end,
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
$function$
;

-- Change my hype meter while my status is on.
create function public.set_out_hype(p_status_id uuid, p_hype smallint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_hype is not null and (p_hype < 0 or p_hype > 100) then
    raise exception 'The hype meter goes from 0 to 100%%' using errcode = 'P0001';
  end if;
  update public.out_statuses set hype = p_hype
   where id = p_status_id and user_id = (select auth.uid())
     and ended_at is null and until > now();
  if not found then
    raise exception 'Status not found' using errcode = '42501';
  end if;
end;
$$;

-- 4. Volunteer to organize ------------------------------------------------------------------------

create table public.organizer_volunteers (
  id           uuid primary key default gen_random_uuid(),
  club_id      uuid not null references public.clubs (id) on delete cascade,
  week_id      uuid not null references public.weeks (id) on delete cascade,
  user_id      uuid not null references public.profiles (id) on delete cascade,
  organizer_id uuid references public.profiles (id) on delete set null,
  status       text not null default 'pending'
               check (status in ('pending', 'approved', 'declined', 'expired')),
  message_id   uuid references public.chat_messages (id) on delete set null,
  responded_at timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (week_id, user_id)
);
create trigger organizer_volunteers_updated_at before update on public.organizer_volunteers
  for each row execute function public.set_updated_at();
alter table public.organizer_volunteers enable row level security;
create policy organizer_volunteers_select on public.organizer_volunteers for select to authenticated
  using (user_id = (select auth.uid()) or organizer_id = (select auth.uid()) or public.is_club_admin(club_id));
grant select on public.organizer_volunteers to authenticated;

-- Falling behind: an active member among the 3 lowest all-time scores, below the club average.
create function public.member_falling_behind(p_club_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  with s as (
    select i.user_id, i.points
      from public.club_scores_internal(p_club_id) i
      join public.club_members m on m.club_id = p_club_id and m.user_id = i.user_id and m.status = 'active'
  ),
  me as (select points from s where user_id = p_user_id)
  select coalesce((select me.points < (select avg(points) from s)
                      and (select count(*) from s where s.points < me.points) < 3
                     from me), false);
$$;

-- Can this member volunteer for the week? (Not the organizer, week open, no meet yet.)
create function public.can_volunteer(p_week_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select now() < w.closes_at and a.status = 'assigned' and a.user_id <> p_user_id
       and exists (select 1 from public.club_members m
                    where m.club_id = w.club_id and m.user_id = p_user_id and m.status = 'active')
       and not exists (select 1 from public.events e
                        where e.club_id = w.club_id and e.week_start = w.week_start
                          and e.status = 'scheduled' and e.organizer_id = a.user_id)
       and not exists (select 1 from public.organizer_volunteers v
                        where v.week_id = w.id and v.user_id = p_user_id)
      from public.weeks w join public.organizer_assignments a on a.week_id = w.id
     where w.id = p_week_id), false);
$$;

-- For Home: am I behind, can I volunteer, and my request's status this week.
create function public.volunteer_state(p_week_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'behind', public.member_falling_behind(w.club_id, (select auth.uid())),
    'can_volunteer', public.can_volunteer(w.id, (select auth.uid())),
    'request', (select v.status from public.organizer_volunteers v
                 where v.week_id = w.id and v.user_id = (select auth.uid())))
    from public.weeks w
   where w.id = p_week_id and coalesce(public.is_club_member(w.club_id), false);
$$;

-- Keeps the chat card in step with the request.
create function public.volunteer_message_status(p_request public.organizer_volunteers)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.chat_messages
     set payload = coalesce(payload, '{}'::jsonb) || jsonb_build_object('status', p_request.status)
   where id = p_request.message_id;
$$;

create function public.volunteer_to_organize(p_week_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_week    public.weeks;
  v_org     uuid;
  v_channel public.chat_channels;
  v_req     public.organizer_volunteers;
  v_msg     uuid;
  v_name    text;
begin
  select * into v_week from public.weeks where id = p_week_id;
  if v_week.id is null or not public.can_volunteer(p_week_id, v_uid) then
    raise exception 'You can''t volunteer for this week' using errcode = 'P0001';
  end if;
  select user_id into v_org from public.organizer_assignments where week_id = p_week_id;

  insert into public.organizer_volunteers (club_id, week_id, user_id, organizer_id)
  values (v_week.club_id, p_week_id, v_uid, v_org)
  returning * into v_req;

  v_name := coalesce(public.member_short_name(v_uid), 'Someone');
  v_channel := public.open_direct_chat(v_week.club_id, v_org);
  insert into public.chat_messages (channel_id, club_id, sender_id, kind, body, payload)
  values (v_channel.id, v_week.club_id, v_uid, 'system',
          '🙋 ' || v_name || ' would like to organize the week of ' || to_char(v_week.week_start, 'FMDD Mon')
            || ' instead of you.',
          jsonb_build_object('volunteer_request', v_req.id, 'status', 'pending'))
  returning id into v_msg;
  update public.organizer_volunteers set message_id = v_msg where id = v_req.id;

  perform public.enqueue_notifications(
    v_week.club_id, array[v_org], 'organizer_replacement',
    '🙋 ' || v_name || ' wants to organize this week',
    'Open the chat to approve or decline.', '/chat/' || v_channel.slug,
    'volunteer:' || v_req.id);
  return v_req.id;
end;
$$;

create function public.respond_volunteer_request(p_request_id uuid, p_approve boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_req  public.organizer_volunteers;
  v_week public.weeks;
  v_a    public.organizer_assignments;
  v_name text;
  v_other public.organizer_volunteers;
begin
  select * into v_req from public.organizer_volunteers where id = p_request_id for update;
  if v_req.id is null then
    raise exception 'Request not found' using errcode = 'P0001';
  end if;
  select * into v_week from public.weeks where id = v_req.week_id;
  select * into v_a from public.organizer_assignments where week_id = v_req.week_id for update;
  if not (v_a.user_id = v_uid or coalesce(public.is_club_admin(v_req.club_id), false)) then
    raise exception 'Only this week''s organizer can answer' using errcode = '42501';
  end if;
  if v_req.status <> 'pending' then
    raise exception 'This request has already been answered' using errcode = 'P0001';
  end if;
  v_name := coalesce(public.member_short_name(v_a.user_id), 'The organizer');

  if coalesce(p_approve, false) then
    if now() >= v_week.closes_at or v_a.status <> 'assigned' then
      raise exception 'This week can''t be handed over any more' using errcode = 'P0001';
    end if;
    -- Volunteering is an extra turn: nobody owes anybody a swap.
    update public.organizer_assignments
       set user_id = v_req.user_id, source = 'swap', status = 'assigned', note = 'Volunteered',
           assigned_by = v_uid, skipped_by = null, swap_settled = false, kept_turn = false
     where id = v_a.id;
    update public.organizer_volunteers set status = 'approved', responded_at = now()
     where id = v_req.id returning * into v_req;
    for v_other in
      update public.organizer_volunteers set status = 'expired', responded_at = now()
       where week_id = v_req.week_id and status = 'pending' returning *
    loop
      perform public.volunteer_message_status(v_other);
    end loop;
    perform public.enqueue_notifications(
      v_req.club_id, array[v_req.user_id], 'organizer_assigned', 'You''re organizing this week!',
      v_name || ' said yes. Plan the meet: 2 others need to check in for +20.', '/events/new',
      'volunteer_ok:' || v_req.id);
  else
    update public.organizer_volunteers set status = 'declined', responded_at = now()
     where id = v_req.id returning * into v_req;
    perform public.enqueue_notifications(
      v_req.club_id, array[v_req.user_id], 'organizer_replacement', v_name || ' is organizing this week',
      'Thanks for offering! Maybe next time.', '/rotation', 'volunteer_no:' || v_req.id);
  end if;
  perform public.volunteer_message_status(v_req);
end;
$$;

-- Monday 10:00: nudge members falling behind (if this week has no meet yet). Requests nobody
-- answered expire after 24 hours or when the week ends.
create function public.run_volunteer_jobs(p_club_id uuid, p_now timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tz     text := (select c.timezone from public.clubs c where c.id = p_club_id);
  v_week   public.weeks;
  v_users  uuid[];
  v_req    public.organizer_volunteers;
  v_nudged int := 0;
  v_expired int := 0;
begin
  select w.* into v_week from public.weeks w
   where w.club_id = p_club_id and w.week_start = public.club_week_start(p_club_id, p_now);
  if v_week.id is not null
     and (p_now at time zone v_tz)::time >= time '10:00'
     and (p_now at time zone v_tz)::date = v_week.week_start
     and public.claim_job(p_club_id, 'behind_nudge', v_week.week_start::text) then
    select array_agg(m.user_id) into v_users
      from public.club_members m
     where m.club_id = p_club_id and m.status = 'active'
       and public.member_falling_behind(p_club_id, m.user_id)
       and public.can_volunteer(v_week.id, m.user_id);
    if coalesce(cardinality(v_users), 0) > 0 then
      perform public.enqueue_notifications(
        p_club_id, v_users, 'points', 'You''re falling behind on points',
        'Volunteer to organize this week''s meet and catch up: +20.', '/',
        'behind:' || v_week.week_start);
      v_nudged := cardinality(v_users);
    end if;
  end if;

  for v_req in
    update public.organizer_volunteers v set status = 'expired', responded_at = p_now
      from public.weeks w
     where w.id = v.week_id and v.club_id = p_club_id and v.status = 'pending'
       and (p_now >= w.closes_at or p_now >= v.created_at + interval '24 hours')
    returning v.*
  loop
    perform public.volunteer_message_status(v_req);
    v_expired := v_expired + 1;
  end loop;
  return jsonb_build_object('nudged', v_nudged, 'expired', v_expired);
end;
$$;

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
                                                       'chat', public.run_chat_jobs(v_club, p_now),
                                                       'offers', public.run_organizer_offer_jobs(v_club, p_now),
                                                       'volunteers', public.run_volunteer_jobs(v_club, p_now),
                                                       'scores', public.run_score_jobs(v_club, p_now)));
    exception when others then
      -- One club's failure must not block the others; its claims roll back and retry next tick.
      v_results := v_results || jsonb_build_object('club_id', v_club, 'error', sqlerrm);
      raise warning 'run_scheduled_jobs(%) failed: %', v_club, sqlerrm;
    end;
  end loop;
  return v_results;
end;
$$;

-- 5. Privileges -----------------------------------------------------------------------------------

revoke all on function public.event_photos_guard() from public, anon, authenticated;
revoke all on function public.can_access_event_photo(text, boolean) from public, anon;
grant execute on function public.can_access_event_photo(text, boolean) to authenticated;
revoke all on function public.start_out(uuid, text, text, int, jsonb, smallint, smallint) from public, anon;
grant execute on function public.start_out(uuid, text, text, int, jsonb, smallint, smallint) to authenticated;
revoke all on function public.set_out_hype(uuid, smallint) from public, anon;
grant execute on function public.set_out_hype(uuid, smallint) to authenticated;
revoke all on function public.member_falling_behind(uuid, uuid) from public, anon, authenticated;
revoke all on function public.can_volunteer(uuid, uuid) from public, anon, authenticated;
revoke all on function public.volunteer_message_status(public.organizer_volunteers) from public, anon, authenticated;
revoke all on function public.run_volunteer_jobs(uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.run_scheduled_jobs(timestamptz) from public, anon, authenticated;
revoke all on function public.volunteer_state(uuid) from public, anon;
revoke all on function public.volunteer_to_organize(uuid) from public, anon;
revoke all on function public.respond_volunteer_request(uuid, boolean) from public, anon;
grant execute on function public.volunteer_state(uuid) to authenticated;
grant execute on function public.volunteer_to_organize(uuid) to authenticated;
grant execute on function public.respond_volunteer_request(uuid, boolean) to authenticated;
