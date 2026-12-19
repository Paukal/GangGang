-- Fill in future weeks (2026-12-19): any future week can be answered early and changed until it
-- ends; past weeks stay locked. Mood is only kept once a week has started. The Monday
-- "availability is open" push skips people who already answered that week.

create or replace function public.submit_week(p_week_id uuid, p_days jsonb, p_mood smallint DEFAULT NULL::smallint, p_mood_comment text DEFAULT NULL::text, p_mood_visible boolean DEFAULT NULL::boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid   uuid := (select auth.uid());
  v_week  public.weeks;
  v_days  int;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  select * into v_week from public.weeks where id = p_week_id;
  if v_week.id is null or not public.is_club_member(v_week.club_id) then
    raise exception 'Week not found' using errcode = 'P0002';
  end if;
  -- Future weeks can be filled in any time; only past weeks are locked.
  if now() >= v_week.closes_at then
    raise exception 'This week is over' using errcode = 'P0001';
  end if;

  if jsonb_typeof(p_days) is distinct from 'array' or jsonb_array_length(p_days) <> 7 then
    raise exception 'Provide availability for all 7 days' using errcode = '22023';
  end if;
  select count(distinct (d ->> 'day')::int) into v_days
  from jsonb_array_elements(p_days) d
  where (d ->> 'day')::int between 1 and 7
    and d ->> 'state' in ('available', 'maybe', 'unavailable');
  if v_days <> 7 then
    raise exception 'Each day 1-7 needs exactly one valid state' using errcode = '22023';
  end if;

  insert into public.weekly_availability (week_id, user_id, day, state)
  select p_week_id, v_uid, (d ->> 'day')::smallint, (d ->> 'state')::public.availability_state
  from jsonb_array_elements(p_days) d
  on conflict (week_id, user_id, day) do update
    set state = excluded.state
    where public.weekly_availability.state is distinct from excluded.state;

  -- Mood is about how you feel now: only once the week has started (future weeks keep none).
  if now() < v_week.opens_at then
    return;
  end if;
  if p_mood is null then
    delete from public.weekly_moods where week_id = p_week_id and user_id = v_uid;
  else
    insert into public.weekly_moods (week_id, user_id, score, comment, is_visible)
    values (
      p_week_id, v_uid, p_mood, nullif(btrim(p_mood_comment), ''),
      coalesce(
        p_mood_visible,
        (select m.mood_visible_default from public.club_members m
          where m.club_id = v_week.club_id and m.user_id = v_uid),
        true
      )
    )
    on conflict (week_id, user_id) do update
      set score = excluded.score, comment = excluded.comment, is_visible = excluded.is_visible;
  end if;
end;
$function$
;

-- Opening a future week in the app creates it (any Monday from this week on).
create function public.ensure_future_week(p_club_id uuid, p_week_start date)
returns public.weeks
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not coalesce(public.is_club_member(p_club_id), false) then
    raise exception 'Not a member of this club' using errcode = '42501';
  end if;
  if p_week_start is null or extract(isodow from p_week_start) <> 1 then
    raise exception 'Weeks start on Monday' using errcode = '22023';
  end if;
  if p_week_start < public.club_week_start(p_club_id) then
    raise exception 'Past weeks can''t be created' using errcode = 'P0001';
  end if;
  return public.ensure_week(p_club_id, p_week_start);
end;
$$;

create or replace function public.run_club_jobs(p_club_id uuid, p_now timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_tz      text;
  v_sched   jsonb;
  v_ws      date;
  v_week    public.weeks;
  v_asg     public.organizer_assignments;
  v_slot    jsonb;
  v_idx     int := 0;
  v_at      timestamptz;
  v_missing uuid[];
  v_summary jsonb;
  v_top     text;
  v_done    text[] := '{}';
begin
  select c.timezone, s.schedule into v_tz, v_sched
  from public.clubs c join public.club_settings s on s.club_id = c.id where c.id = p_club_id;

  v_ws := public.club_week_start(p_club_id, p_now);
  v_week := public.ensure_week(p_club_id, v_ws);
  perform public.ensure_week(p_club_id, v_ws + 7);

  -- 1. Week opens: assign organizer, invite everyone to submit.
  if p_now >= v_week.opens_at and p_now < v_week.closes_at
     and public.claim_job(p_club_id, 'week_open', v_ws::text) then
    v_asg := public.assign_organizer(v_week.id);
    -- Only people who haven't already filled in this week (early answers count).
    perform public.enqueue_notifications(
      p_club_id,
      array(select u from unnest(public.active_member_ids(p_club_id)) as u
             where not exists (select 1 from public.weekly_availability a
                                where a.week_id = v_week.id and a.user_id = u)),
      'availability_open',
      'When are you free this week?',
      'Weekly availability is open. Deadline: ' || to_char(v_week.deadline_at at time zone v_tz, 'Dy HH24:MI') || '.',
      '/availability', 'availability_open:' || v_ws);
    if v_asg.id is not null then
      perform public.enqueue_notifications(
        p_club_id, array[v_asg.user_id], 'organizer_assigned', 'You''re organizing this week',
        'You''re this week''s organizer. Check availability on Wednesday and plan the meet.',
        '/rotation', 'organizer_assigned:' || v_ws || ':' || v_asg.user_id);
    end if;
    v_done := array_append(v_done, 'week_open');
  end if;

  -- 2. Reminders before the deadline, only to active members who haven't submitted.
  for v_slot in select * from jsonb_array_elements(coalesce(v_sched -> 'availability_reminders', '[]')) loop
    v_idx := v_idx + 1;
    v_at := public.schedule_ts(v_tz, v_ws, v_slot);
    if p_now >= v_at and p_now < v_week.deadline_at and p_now >= v_week.opens_at
       and public.claim_job(p_club_id, 'availability_reminder:' || v_idx, v_ws::text) then
      select coalesce(array_agg(m.user_id), '{}') into v_missing
      from public.club_members m
      where m.club_id = p_club_id and m.status = 'active'
        and not exists (select 1 from public.weekly_availability a
                        where a.week_id = v_week.id and a.user_id = m.user_id);
      perform public.enqueue_notifications(
        p_club_id, v_missing, 'availability_reminder', 'Reminder: availability',
        'You haven''t shared your availability yet. Deadline: '
          || to_char(v_week.deadline_at at time zone v_tz, 'Dy HH24:MI') || '.',
        '/availability', 'availability_reminder:' || v_ws || ':' || v_idx);
      v_done := array_append(v_done, 'availability_reminder:' || v_idx);
    end if;
  end loop;

  -- 3. Organizer summary.
  v_at := public.schedule_ts(v_tz, v_ws, v_sched -> 'organizer_summary');
  if p_now >= v_at and p_now < v_week.closes_at
     and public.claim_job(p_club_id, 'organizer_summary', v_ws::text) then
    select * into v_asg from public.organizer_assignments where week_id = v_week.id;
    if v_asg.id is not null then
      v_summary := public.compute_week_summary(v_week.id);
      select string_agg(public.day_name(d::int) || ' (' || (v_summary -> 'days' -> (d::int - 1) ->> 'available') || ')', ', ')
        into v_top from jsonb_array_elements_text(v_summary -> 'top_days') d;
      perform public.enqueue_notifications(
        p_club_id, array[v_asg.user_id], 'organizer_summary', 'Availability summary',
        coalesce('Best days: ' || v_top || '. ', 'No one is available yet. ')
          || (v_summary ->> 'submitted_count') || ' of ' || (v_summary ->> 'member_count')
          || ' members responded. Time to plan the meet!',
        '/availability', 'organizer_summary:' || v_ws);
    end if;
    v_done := array_append(v_done, 'organizer_summary');
  end if;

  return jsonb_build_object('club_id', p_club_id, 'week_start', v_ws, 'ran', to_jsonb(v_done));
end;
$function$
;

revoke execute on function public.ensure_future_week(uuid, date) from public, anon;
grant execute on function public.ensure_future_week(uuid, date) to authenticated;
revoke execute on function public.submit_week(uuid, jsonb, smallint, text, boolean) from public, anon;
grant execute on function public.submit_week(uuid, jsonb, smallint, text, boolean) to authenticated;
revoke execute on function public.run_club_jobs(uuid, timestamp with time zone) from public, anon, authenticated;
