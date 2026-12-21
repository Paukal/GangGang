-- Leaderboard, streaks and points news.
--
-- * club_leaderboard(club, 'all' | 'month' | 'week'): points per member for the period, ranked,
--   plus streaks (events attended in a row, meets organized in a row). Points are never reset;
--   month and week only count what happened in that period.
-- * Points notifications ("+10 for Bowling · you're #2") in a new 'points' category.
-- * Home feed line: "Tomas organized Bowling · +20".

-- 1. Schema ---------------------------------------------------------------------------------------

alter table public.notifications drop constraint notifications_category_check;
alter table public.notifications add constraint notifications_category_check check (category in (
  'availability_open', 'availability_reminder', 'organizer_assigned', 'organizer_summary',
  'organizer_replacement', 'event_created', 'event_updated', 'event_cancelled', 'event_reminder',
  'monthly_table_reminder', 'chat_message', 'announcement', 'poll', 'reaction', 'mention', 'photo',
  'poll_reminder', 'celebration', 'missed_messages', 'call', 'spontaneous', 'points'));
alter table public.notification_preferences drop constraint notification_preferences_category_check;
alter table public.notification_preferences add constraint notification_preferences_category_check check (category in (
  'availability_open', 'availability_reminder', 'organizer_assigned', 'organizer_summary',
  'organizer_replacement', 'event_created', 'event_updated', 'event_cancelled', 'event_reminder',
  'monthly_table_reminder', 'chat_message', 'announcement', 'poll', 'reaction', 'mention', 'photo',
  'poll_reminder', 'celebration', 'missed_messages', 'call', 'spontaneous', 'points'));

alter table public.club_activity drop constraint club_activity_kind_check;
alter table public.club_activity add constraint club_activity_kind_check
  check (kind in ('photo_changed', 'photo_comment', 'mood', 'photo_reaction', 'organized'));
alter table public.club_activity add column detail text check (char_length(detail) <= 120);

-- 2. Leaderboard ----------------------------------------------------------------------------------

create function public.club_leaderboard(p_club_id uuid, p_period text default 'all')
returns table (user_id uuid, attended int, organized int, failed int, points int, rank int,
               attend_streak int, organize_streak int)
language sql
stable
security definer
set search_path = ''
as $$
  with club as (
    select c.timezone as tz,
           case p_period
             when 'week' then public.club_week_start(c.id, now())
             when 'month' then date_trunc('month', now() at time zone c.timezone)::date
           end as since
      from public.clubs c
     where c.id = p_club_id and coalesce(public.is_club_member(p_club_id), false)
  ),
  members as (
    select m.user_id from public.club_members m, club
     where m.club_id = p_club_id and m.status in ('active', 'paused')
  ),
  -- Each change counts on the day it's about: the event, the week, or (admin) when it was made.
  ledger as (
    select l.user_id, l.kind, l.delta
      from public.points_ledger l
      cross join club
      left join public.events e on e.id = l.event_id
      left join public.weeks w on w.id = l.week_id
     where l.club_id = p_club_id
       and (club.since is null
            or coalesce((e.starts_at at time zone club.tz)::date, w.week_start,
                        (l.created_at at time zone club.tz)::date) >= club.since)
  ),
  sums as (
    select m.user_id,
           greatest(0, coalesce(sum(l.delta) filter (where l.kind = 'attended'), 0))::int  as attended,
           greatest(0, coalesce(sum(l.delta) filter (where l.kind = 'organized'), 0))::int as organized,
           greatest(0, coalesce(sum(l.delta) filter (where l.kind = 'failed'), 0))::int    as failed
      from members m
      left join ledger l on l.user_id = m.user_id
     group by m.user_id
  ),
  -- Settled events, newest first, for attendance streaks.
  settled as (
    select e.id, e.starts_at from public.events e
     where e.club_id = p_club_id and e.status = 'scheduled' and e.attendance_settled_at is not null
  ),
  went as (
    select distinct l.event_id, l.user_id from public.points_ledger l
     where l.club_id = p_club_id and l.kind = 'attended' and l.event_id is not null
  ),
  streaks as (
    select m.user_id,
           (select count(*) from settled s
             where s.starts_at > coalesce(
               (select max(s2.starts_at) from settled s2
                 where not exists (select 1 from went g where g.event_id = s2.id and g.user_id = m.user_id)),
               '-infinity'::timestamptz))::int as attend_streak,
           (select count(*) from public.points_ledger o
              join public.weeks ow on ow.id = o.week_id
             where o.club_id = p_club_id and o.user_id = m.user_id and o.source = 'auto'
               and o.kind = 'organized'
               and ow.week_start > coalesce(
                 (select max(fw.week_start) from public.points_ledger f
                    join public.weeks fw on fw.id = f.week_id
                   where f.club_id = p_club_id and f.user_id = m.user_id and f.source = 'auto'
                     and f.kind = 'failed'),
                 '-infinity'::date))::int as organize_streak
      from members m
  )
  select s.user_id, s.attended, s.organized, s.failed, p.points,
         (rank() over (order by p.points desc))::int,
         st.attend_streak, st.organize_streak
    from sums s
    cross join lateral (select greatest(0, s.attended * 10 + s.organized * 20 - s.failed * 20)::int as points) p
    join streaks st on st.user_id = s.user_id
   order by p.points desc, s.user_id;
$$;

-- club_scores without the membership check (runs from scheduled jobs, where there's no user).
create function public.club_scores_internal(p_club_id uuid)
returns table (user_id uuid, points int)
language sql
stable
security definer
set search_path = ''
as $$
  select m.user_id,
         greatest(0, greatest(0, coalesce(sum(l.delta) filter (where l.kind = 'attended'), 0)) * 10
                   + greatest(0, coalesce(sum(l.delta) filter (where l.kind = 'organized'), 0)) * 20
                   - greatest(0, coalesce(sum(l.delta) filter (where l.kind = 'failed'), 0)) * 20)::int
    from public.club_members m
    left join public.points_ledger l on l.club_id = m.club_id and l.user_id = m.user_id
   where m.club_id = p_club_id and m.status in ('active', 'paused')
   group by m.user_id;
$$;

-- All-time rank and points of one member (for notifications).
create function public.member_rank_text(p_club_id uuid, p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  with scores as (
    select s.user_id, s.points, rank() over (order by s.points desc) as r
      from public.club_scores_internal(p_club_id) s
  )
  select 'You''re #' || r || ' with ' || points || ' points.' from scores where user_id = p_user_id;
$$;

-- 3. Points news ----------------------------------------------------------------------------------

create or replace function public.settle_event_attendance(p_event_id uuid, p_now timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event public.events;
  v_since date;
  v_user  uuid;
begin
  select * into v_event from public.events where id = p_event_id for update;
  if not found or v_event.attendance_settled_at is not null then return; end if;
  select s.scores_since into v_since from public.club_settings s where s.club_id = v_event.club_id;

  if v_event.status = 'scheduled'
     and (v_event.starts_at at time zone (select c.timezone from public.clubs c where c.id = v_event.club_id))::date >= coalesce(v_since, current_date) then
    for v_user in
      insert into public.points_ledger (club_id, user_id, kind, delta, event_id, source, reason)
      select v_event.club_id, c.user_id, 'attended', 1, v_event.id, 'auto', v_event.title
        from public.event_checkins c
        join public.club_members m on m.club_id = v_event.club_id and m.user_id = c.user_id
       where c.event_id = v_event.id
      on conflict do nothing
      returning user_id
    loop
      perform public.enqueue_notifications(
        v_event.club_id, array[v_user], 'points', '+10 for ' || v_event.title,
        coalesce(public.member_rank_text(v_event.club_id, v_user), ''),
        '/leaderboard', 'points_attended:' || v_event.id || ':' || v_user);
    end loop;
  end if;
  update public.events set attendance_settled_at = p_now where id = v_event.id;
end;
$$;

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
  v_meet    public.events;
  v_week    text;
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
    v_meet := null;
    select e.* into v_meet from public.events e
     where e.club_id = p_club_id and e.week_start = v_row.week_start and e.status = 'scheduled'
       and e.organizer_id = v_row.user_id and e.starts_at <= p_now
       and (select count(*) from public.event_checkins c
             where c.event_id = e.id and c.user_id <> v_row.user_id) >= 2
     order by e.starts_at
     limit 1;
    if v_meet.id is null and (v_row.status = 'replacement_requested' or public.organizer_excused(v_row.week_id)) then
      v_excused := v_excused + 1;
      continue;
    end if;
    v_week := to_char(v_row.week_start, 'FMDD Mon');
    insert into public.points_ledger (club_id, user_id, kind, delta, week_id, source, reason)
    values (p_club_id, v_row.user_id, case when v_meet.id is not null then 'organized' else 'failed' end, 1,
            v_row.week_id, 'auto', 'Week of ' || to_char(v_row.week_start, 'DD Mon'))
    on conflict do nothing;
    if v_meet.id is not null then
      insert into public.club_activity (club_id, actor_id, kind, week_id, detail)
      values (p_club_id, v_row.user_id, 'organized', v_row.week_id, left(v_meet.title, 120));
      perform public.enqueue_notifications(
        p_club_id, array[v_row.user_id], 'points', '+20 for organizing ' || v_meet.title,
        coalesce(public.member_rank_text(p_club_id, v_row.user_id), ''),
        '/leaderboard', 'points_week:' || v_row.week_id);
    else
      perform public.enqueue_notifications(
        p_club_id, array[v_row.user_id], 'points', '−20: no meet in the week of ' || v_week,
        'At least 2 others need to check in at your meet. '
          || coalesce(public.member_rank_text(p_club_id, v_row.user_id), ''),
        '/leaderboard', 'points_week:' || v_row.week_id);
    end if;
    v_weeks := v_weeks + 1;
  end loop;

  return jsonb_build_object('asked', v_asked, 'settled_events', v_events, 'settled_weeks', v_weeks,
                            'excused_weeks', v_excused);
end;
$$;

-- 4. Privileges -----------------------------------------------------------------------------------

revoke all on function public.club_scores_internal(uuid) from public, anon, authenticated;
revoke all on function public.member_rank_text(uuid, uuid) from public, anon, authenticated;
revoke all on function public.settle_event_attendance(uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.run_score_jobs(uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.club_leaderboard(uuid, text) from public, anon;
grant execute on function public.club_leaderboard(uuid, text) to authenticated;
