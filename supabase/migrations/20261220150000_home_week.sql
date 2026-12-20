-- Home in one request: makes sure the current week exists and returns what the Home screen
-- shows for it (week, summary, organizer, whether I answered, whether a meet is planned, moods).
-- Before, Home waited for ensure_current_week and then made 6 more requests.
--
-- security invoker: every read below goes through the caller's own RLS, exactly like the
-- separate queries it replaces (hidden moods stay hidden, other clubs stay invisible).

create function public.home_week(p_club_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_week public.weeks;
  v_uid uuid := auth.uid();
begin
  v_week := public.ensure_current_week(p_club_id);

  return jsonb_build_object(
    'week', to_jsonb(v_week),
    'summary', public.week_summary(v_week.id),
    'organizer', (
      select to_jsonb(a) || jsonb_build_object(
        'week', jsonb_build_object('week_start', v_week.week_start, 'closes_at', v_week.closes_at),
        'profile', (
          select jsonb_build_object(
            'first_name', p.first_name, 'last_name', p.last_name, 'nickname', p.nickname,
            'email', p.email, 'avatar_path', p.avatar_path, 'avatar_url', p.avatar_url)
          from public.profiles p where p.id = a.user_id))
      from public.organizer_assignments a
      where a.week_id = v_week.id
      limit 1),
    'submitted', exists (
      select 1 from public.weekly_availability r
      where r.week_id = v_week.id and r.user_id = v_uid),
    'has_week_event', exists (
      select 1 from public.events e
      where e.club_id = p_club_id and e.week_start = v_week.week_start
        and e.status = 'scheduled'),
    'moods', coalesce((
      select jsonb_agg(to_jsonb(m)) from public.weekly_moods m where m.week_id = v_week.id),
      '[]'::jsonb)
  );
end;
$$;

revoke all on function public.home_week(uuid) from public, anon;
grant execute on function public.home_week(uuid) to authenticated;
