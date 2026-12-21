-- "Can't organize this week" and fair weeks for organizers.
--
-- 1. Skip: the organizer taps "Can't organize this week". Whoever is next in the rotation gets a
--    notification and a question on Home. Take over → they organize this week and the organizer
--    takes their next turn instead (a swap). Can't → the next person is asked (also after 24 h with
--    no answer). Nobody takes it → no penalty and the organizer keeps the turn for next week.
-- 2. No-penalty weeks: when, on every day the organizer is free (or maybe), fewer than 3 other
--    members are free, a week without a meet isn't counted as failed, and the organizer keeps the
--    turn for next week (once in a row, so one person can't block the rotation).

-- 1. Schema ---------------------------------------------------------------------------------------

alter table public.organizer_assignments
  add column skipped_by uuid references public.profiles (id) on delete set null,
  add column swap_settled boolean not null default false,
  add column kept_turn boolean not null default false;

grant select (skipped_by, swap_settled, kept_turn) on public.organizer_assignments to authenticated;

create table public.organizer_offers (
  id           uuid primary key default gen_random_uuid(),
  club_id      uuid not null references public.clubs (id) on delete cascade,
  week_id      uuid not null references public.weeks (id) on delete cascade,
  user_id      uuid not null references public.profiles (id) on delete cascade,
  status       text not null default 'offered'
               check (status in ('offered', 'accepted', 'declined', 'expired')),
  responded_at timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (week_id, user_id)
);
create index organizer_offers_open_idx on public.organizer_offers (user_id) where status = 'offered';

create trigger organizer_offers_updated_at before update on public.organizer_offers
  for each row execute function public.set_updated_at();

alter table public.organizer_offers enable row level security;
create policy organizer_offers_select on public.organizer_offers for select to authenticated
  using (user_id = (select auth.uid()) or public.is_club_admin(club_id));
-- Writes only through the functions below.
grant select on public.organizer_offers to authenticated;
alter publication supabase_realtime add table public.organizer_offers;

-- 2. Helpers --------------------------------------------------------------------------------------

-- True when the week's organizer filled in their week and, on every day they were free or maybe,
-- fewer than 3 other active members were free.
create function public.organizer_excused(p_week_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select exists (select 1 from public.weekly_availability me
                    where me.week_id = a.week_id and me.user_id = a.user_id)
       and not exists (
         select 1 from public.weekly_availability me
          where me.week_id = a.week_id and me.user_id = a.user_id
            and me.state in ('available', 'maybe')
            and (select count(*)
                   from public.weekly_availability o
                   join public.club_members m on m.club_id = a.club_id and m.user_id = o.user_id
                                              and m.status = 'active'
                  where o.week_id = a.week_id and o.day = me.day
                    and o.user_id <> a.user_id and o.state = 'available') >= 3)
      from public.organizer_assignments a
     where a.week_id = p_week_id), false);
$$;

-- Asks the next person in the rotation to take over a week whose organizer can't. Does nothing if
-- someone is already being asked, or when everybody has been asked.
create function public.offer_next_organizer(p_week_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_a    public.organizer_assignments;
  v_week public.weeks;
  v_from uuid;
  v_pos  int;
  v_next uuid;
begin
  select * into v_a from public.organizer_assignments where week_id = p_week_id for update;
  select * into v_week from public.weeks where id = p_week_id;
  if v_a.id is null or v_a.status <> 'replacement_requested' or now() >= v_week.closes_at then
    return null;
  end if;
  if exists (select 1 from public.organizer_offers
              where week_id = p_week_id and status = 'offered') then
    return null;
  end if;

  v_from := coalesce(v_a.skipped_by, v_a.user_id);
  select r.position into v_pos from public.organizer_rotation r
   where r.club_id = v_a.club_id and r.user_id = v_from;

  select r.user_id into v_next
    from public.organizer_rotation r
    join public.club_members m on m.club_id = r.club_id and m.user_id = r.user_id
   where r.club_id = v_a.club_id and r.eligible and m.status = 'active'
     and r.user_id <> v_a.user_id and r.user_id <> v_from
     and not exists (select 1 from public.organizer_offers o
                      where o.week_id = p_week_id and o.user_id = r.user_id)
   order by (r.position <= coalesce(v_pos, 0)), r.position
   limit 1;
  if v_next is null then
    return null;
  end if;

  insert into public.organizer_offers (club_id, week_id, user_id) values (v_a.club_id, p_week_id, v_next);
  perform public.enqueue_notifications(
    v_a.club_id, array[v_next], 'organizer_replacement', 'Can you organize this week?',
    coalesce(public.member_short_name(v_from), 'This week''s organizer') || ' can''t organize the week of '
      || to_char(v_week.week_start, 'FMDD Mon') || '. Will you take over? You''d swap turns.',
    '/', 'organizer_offer:' || v_week.week_start || ':' || v_next);
  return v_next;
end;
$$;

-- 3. Client functions -----------------------------------------------------------------------------

-- "Can't organize this week": asks the next person in the rotation instead of everyone.
create or replace function public.request_organizer_replacement(p_week_id uuid, p_note text default null)
returns public.organizer_assignments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_week   public.weeks;
  v_result public.organizer_assignments;
begin
  select w.* into v_week from public.weeks w where w.id = p_week_id;
  update public.organizer_assignments
     set status = 'replacement_requested', note = nullif(btrim(p_note), ''), skipped_by = v_uid,
         swap_settled = false
   where week_id = p_week_id and user_id = v_uid and status = 'assigned'
     and now() < v_week.closes_at
  returning * into v_result;
  if v_result.id is null then
    raise exception 'You are not the organizer of this week' using errcode = 'P0001';
  end if;

  perform public.offer_next_organizer(p_week_id);
  return v_result;
end;
$$;

-- Taking over (from the Home question or the Rotation page). The organizer who couldn't takes the
-- new organizer's next turn.
create or replace function public.take_over_organizer(p_week_id uuid)
returns public.organizer_assignments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid      uuid := (select auth.uid());
  v_previous uuid;
  v_week     public.weeks;
  v_result   public.organizer_assignments;
begin
  select * into v_week from public.weeks where id = p_week_id;
  if v_week.id is null or not exists (
       select 1 from public.club_members
       where club_id = v_week.club_id and user_id = v_uid and status = 'active') then
    raise exception 'Only active members can take over' using errcode = '42501';
  end if;

  select user_id into v_previous from public.organizer_assignments where week_id = p_week_id for update;
  update public.organizer_assignments
     set user_id = v_uid, source = 'swap', status = 'assigned', assigned_by = v_uid, note = null,
         skipped_by = coalesce(skipped_by, v_previous), swap_settled = false
   where week_id = p_week_id and status = 'replacement_requested' and user_id <> v_uid
     and now() < v_week.closes_at
  returning * into v_result;
  if v_result.id is null then
    raise exception 'No replacement is needed for this week' using errcode = 'P0001';
  end if;

  update public.organizer_offers
     set status = case when user_id = v_uid then 'accepted' else 'expired' end, responded_at = now()
   where week_id = p_week_id and status = 'offered';

  perform public.enqueue_notifications(
    v_week.club_id, array[v_previous], 'organizer_replacement', 'Replacement found',
    coalesce(public.member_short_name(v_uid), 'Someone') || ' took over organizing the week of '
      || to_char(v_week.week_start, 'FMDD Mon') || '. You''ll take their next turn.',
    '/rotation', 'organizer_replaced:' || v_week.week_start || ':' || v_uid);
  return v_result;
end;
$$;

-- Answer to "Can you organize this week?".
create function public.respond_organizer_offer(p_week_id uuid, p_accept boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if not exists (select 1 from public.organizer_offers
                  where week_id = p_week_id and user_id = v_uid and status = 'offered') then
    raise exception 'This question has already been answered' using errcode = 'P0001';
  end if;
  if coalesce(p_accept, false) then
    perform public.take_over_organizer(p_week_id);
  else
    update public.organizer_offers set status = 'declined', responded_at = now()
     where week_id = p_week_id and user_id = v_uid and status = 'offered';
    perform public.offer_next_organizer(p_week_id);
  end if;
end;
$$;

-- An admin change isn't a cover: no swap is owed and open questions are closed.
create or replace function public.override_organizer(p_week_id uuid, p_user_id uuid)
returns public.organizer_assignments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_week   public.weeks;
  v_result public.organizer_assignments;
begin
  select * into v_week from public.weeks where id = p_week_id;
  if v_week.id is null or not public.is_club_admin(v_week.club_id) then
    raise exception 'Administrator role required' using errcode = '42501';
  end if;
  if now() >= v_week.closes_at then
    raise exception 'This week is already over' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.club_members
                 where club_id = v_week.club_id and user_id = p_user_id and status = 'active') then
    raise exception 'Organizer must be an active member' using errcode = 'P0001';
  end if;

  insert into public.organizer_assignments (club_id, week_id, user_id, source, assigned_by)
  values (v_week.club_id, p_week_id, p_user_id, 'override', (select auth.uid()))
  on conflict (week_id) do update
    set user_id = excluded.user_id, source = 'override', status = 'assigned',
        assigned_by = excluded.assigned_by, note = null, skipped_by = null, swap_settled = false,
        kept_turn = false
  returning * into v_result;

  update public.organizer_offers set status = 'expired', responded_at = now()
   where week_id = p_week_id and status = 'offered';

  perform public.enqueue_notifications(
    v_week.club_id, array[p_user_id], 'organizer_assigned',
    'You''re organizing this week', 'An administrator assigned you as organizer for the week of '
      || to_char(v_week.week_start, 'DD Mon') || '.',
    '/rotation', 'organizer_assigned:' || v_week.week_start || ':' || p_user_id);
  return v_result;
end;
$$;

-- 4. Rotation: kept turns and swaps ---------------------------------------------------------------

create or replace function public.assign_organizer(p_week_id uuid)
returns public.organizer_assignments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_week   public.weeks;
  v_result public.organizer_assignments;
  v_prev   public.organizer_assignments;
  v_pick   record;
  v_owed   record;
begin
  select * into v_result from public.organizer_assignments where week_id = p_week_id;
  if found then
    return v_result;
  end if;

  select * into v_week from public.weeks where id = p_week_id;
  if v_week.id is null then
    raise exception 'Unknown week %', p_week_id;
  end if;

  -- Last week's organizer keeps the turn when there was no meet and it wasn't their fault (too
  -- few free people, or they asked for a replacement and nobody took over). Once in a row.
  select a.* into v_prev
    from public.organizer_assignments a
    join public.weeks w on w.id = a.week_id
   where a.club_id = v_week.club_id and w.week_start = v_week.week_start - 7;
  if v_prev.id is not null and not v_prev.kept_turn
     and not exists (select 1 from public.events e
                      where e.club_id = v_week.club_id and e.week_start = v_week.week_start - 7
                        and e.status = 'scheduled' and e.organizer_id = v_prev.user_id)
     and (v_prev.status = 'replacement_requested' or public.organizer_excused(v_prev.week_id))
     and exists (select 1 from public.organizer_rotation r
                   join public.club_members m on m.club_id = r.club_id and m.user_id = r.user_id
                  where r.club_id = v_week.club_id and r.user_id = v_prev.user_id
                    and r.eligible and m.status = 'active') then
    insert into public.organizer_assignments (club_id, week_id, user_id, source, kept_turn, note)
    values (v_week.club_id, p_week_id, v_prev.user_id, 'rotation', true, 'Kept their turn from last week')
    on conflict (week_id) do nothing;
    select * into v_result from public.organizer_assignments where week_id = p_week_id;
    return v_result;
  end if;

  select * into v_pick
  from public.next_in_rotation(v_week.club_id, public.rotation_pointer(v_week.club_id, v_week.week_start));
  if v_pick.user_id is null then
    return null; -- nobody eligible
  end if;

  -- Swap: someone who couldn't organize takes the turn of the person who covered for them.
  select a.id, a.skipped_by into v_owed
    from public.organizer_assignments a
    join public.club_members m on m.club_id = a.club_id and m.user_id = a.skipped_by and m.status = 'active'
    join public.organizer_rotation r on r.club_id = a.club_id and r.user_id = a.skipped_by and r.eligible
   where a.club_id = v_week.club_id and a.user_id = v_pick.user_id
     and a.skipped_by is not null and a.skipped_by <> a.user_id and not a.swap_settled
   order by a.created_at
   limit 1;

  if v_owed.id is not null then
    update public.organizer_assignments set swap_settled = true where id = v_owed.id;
    insert into public.organizer_assignments (club_id, week_id, user_id, rotation_user_id, rotation_position, source, note)
    values (v_week.club_id, p_week_id, v_owed.skipped_by, v_pick.user_id, v_pick.rotation_position, 'swap',
            'Swapped turns')
    on conflict (week_id) do nothing;
  else
    insert into public.organizer_assignments (club_id, week_id, user_id, rotation_user_id, rotation_position, source)
    values (v_week.club_id, p_week_id, v_pick.user_id, v_pick.user_id, v_pick.rotation_position, 'rotation')
    on conflict (week_id) do nothing;
  end if;

  select * into v_result from public.organizer_assignments where week_id = p_week_id;
  return v_result;
end;
$$;

-- 5. Scores: no penalty for weeks that weren't the organizer's fault --------------------------------

create or replace function public.run_score_jobs(p_club_id uuid, p_now timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tz      text := (select c.timezone from public.clubs c where c.id = p_club_id);
  v_since   date;
  v_event   public.events;
  v_row     record;
  v_due     timestamptz;
  v_asked   int := 0;
  v_events  int := 0;
  v_weeks   int := 0;
  v_excused int := 0;
  v_ok      boolean;
begin
  select s.scores_since into v_since from public.club_settings s where s.club_id = p_club_id;
  v_since := coalesce(v_since, current_date);

  for v_event in
    select * from public.events e
     where e.club_id = p_club_id and e.status = 'scheduled' and e.attendance_settled_at is null
       and (e.starts_at at time zone v_tz)::date >= v_since
       and e.starts_at <= p_now
  loop
    -- "Who came?" to the organizer at 10:00 the day after it ends.
    v_due := ((((public.event_end(v_event) at time zone v_tz)::date) + 1) + time '10:00') at time zone v_tz;
    if v_event.organizer_id is not null and v_event.attendance_confirmed_at is null
       and p_now >= v_due and p_now < public.attendance_lock_at(v_event)
       and public.claim_job(p_club_id, 'attendance_ask', v_event.id::text) then
      perform public.enqueue_notifications(
        p_club_id, array[v_event.organizer_id], 'organizer_summary',
        'Who came to ' || v_event.title || '?',
        'Tick who was there so they get their points. If you don''t, check-ins count.',
        '/events/' || v_event.id, 'attendance_ask:' || v_event.id);
      v_asked := v_asked + 1;
    end if;
    if p_now >= public.attendance_lock_at(v_event) then
      perform public.settle_event_attendance(v_event.id, p_now);
      v_events := v_events + 1;
    end if;
  end loop;

  -- Weeks that ended at least 3 days ago: organized, failed, or not counted.
  for v_row in
    select w.id as week_id, w.week_start, a.user_id, a.status
      from public.weeks w
      join public.organizer_assignments a on a.week_id = w.id
     where w.club_id = p_club_id and w.week_start >= v_since
       and p_now >= w.closes_at + interval '3 days'
       and not exists (select 1 from public.scheduled_job_runs j
                        where j.club_id = p_club_id and j.job_key = 'organizer_score'
                          and j.period_key = w.id::text)
  loop
    if not public.claim_job(p_club_id, 'organizer_score', v_row.week_id::text) then continue; end if;
    v_ok := exists (
      select 1 from public.events e
       where e.club_id = p_club_id and e.week_start = v_row.week_start and e.status = 'scheduled'
         and e.organizer_id = v_row.user_id and e.starts_at <= p_now
         and (select count(*) from public.event_checkins c
               where c.event_id = e.id and c.user_id <> v_row.user_id) >= 2);
    if not v_ok and (v_row.status = 'replacement_requested' or public.organizer_excused(v_row.week_id)) then
      v_excused := v_excused + 1;
      continue;
    end if;
    insert into public.points_ledger (club_id, user_id, kind, delta, week_id, source, reason)
    values (p_club_id, v_row.user_id, case when v_ok then 'organized' else 'failed' end, 1,
            v_row.week_id, 'auto', 'Week of ' || to_char(v_row.week_start, 'DD Mon'))
    on conflict do nothing;
    v_weeks := v_weeks + 1;
  end loop;

  return jsonb_build_object('asked', v_asked, 'settled_events', v_events, 'settled_weeks', v_weeks,
                            'excused_weeks', v_excused);
end;
$$;

-- 6. Offers nobody answered: after 24 h ask the next person; close them when the week ends ---------

create function public.run_organizer_offer_jobs(p_club_id uuid, p_now timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_offer  record;
  v_passed int := 0;
  v_closed int := 0;
begin
  for v_offer in
    select o.id, o.week_id, w.closes_at, o.created_at
      from public.organizer_offers o
      join public.weeks w on w.id = o.week_id
     where o.club_id = p_club_id and o.status = 'offered'
       and (p_now >= w.closes_at or p_now >= o.created_at + interval '24 hours')
  loop
    update public.organizer_offers set status = 'expired', responded_at = p_now where id = v_offer.id;
    if p_now >= v_offer.closes_at then
      v_closed := v_closed + 1;
    else
      perform public.offer_next_organizer(v_offer.week_id);
      v_passed := v_passed + 1;
    end if;
  end loop;
  return jsonb_build_object('passed_on', v_passed, 'closed', v_closed);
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

-- 7. Privileges -----------------------------------------------------------------------------------

revoke all on function public.organizer_excused(uuid) from public, anon, authenticated;
revoke all on function public.offer_next_organizer(uuid) from public, anon, authenticated;
revoke all on function public.assign_organizer(uuid) from public, anon, authenticated;
revoke all on function public.run_score_jobs(uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.run_organizer_offer_jobs(uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.run_scheduled_jobs(timestamptz) from public, anon, authenticated;
revoke all on function public.request_organizer_replacement(uuid, text) from public, anon;
revoke all on function public.take_over_organizer(uuid) from public, anon;
revoke all on function public.respond_organizer_offer(uuid, boolean) from public, anon;
revoke all on function public.override_organizer(uuid, uuid) from public, anon;
grant execute on function public.request_organizer_replacement(uuid, text) to authenticated;
grant execute on function public.take_over_organizer(uuid) to authenticated;
grant execute on function public.respond_organizer_offer(uuid, boolean) to authenticated;
grant execute on function public.override_organizer(uuid, uuid) to authenticated;
