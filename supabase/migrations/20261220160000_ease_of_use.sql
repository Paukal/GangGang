-- Ease-of-use pass:
--   * home_week also returns what's waiting on me (events to answer, polls to vote in),
--     whether last week can be repeated, and birthdays in the next 7 days.
--   * repeat_last_week: copy my answers from last week (Availability button and a
--     notification button). Moods are not copied.
--   * search_messages: find messages in the chats I can see.
--   * Pinned messages: up to 5 per chat, any member can pin or unpin.
--   * reopen_out: Undo after ending my "I'm out" / "I'm free".
--   * Chat pushes stack: a second unread message in the same chat says "3 new messages".
--   * More notification buttons: "Same as last week" and "I'm coming" / "Can't today".

-- ---------------------------------------------------------------- repeat last week

create function public.repeat_last_week(p_week_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_week public.weeks;
  v_prev uuid;
  v_n    int;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  select * into v_week from public.weeks where id = p_week_id;
  if v_week.id is null or not coalesce(public.is_club_member(v_week.club_id), false) then
    raise exception 'Week not found' using errcode = 'P0002';
  end if;
  if now() >= v_week.closes_at then
    raise exception 'This week is over' using errcode = 'P0001';
  end if;
  select w.id into v_prev from public.weeks w
   where w.club_id = v_week.club_id and w.week_start = v_week.week_start - 7;
  select count(*) into v_n from public.weekly_availability
   where week_id = v_prev and user_id = v_uid;
  if v_prev is null or v_n < 7 then
    raise exception 'You didn''t fill in last week' using errcode = 'P0001';
  end if;

  insert into public.weekly_availability (week_id, user_id, day, state)
  select p_week_id, v_uid, a.day, a.state
    from public.weekly_availability a
   where a.week_id = v_prev and a.user_id = v_uid
  on conflict (week_id, user_id, day) do update
    set state = excluded.state
    where public.weekly_availability.state is distinct from excluded.state;
  return 7;
end;
$$;

-- ---------------------------------------------------------------- Home

create or replace function public.home_week(p_club_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_week  public.weeks;
  v_uid   uuid := auth.uid();
  v_today date := (now() at time zone 'Europe/Vilnius')::date;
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
    'can_repeat', (
      select count(*) = 7 from public.weekly_availability r
        join public.weeks w on w.id = r.week_id
       where w.club_id = p_club_id and w.week_start = v_week.week_start - 7
         and r.user_id = v_uid),
    'has_week_event', exists (
      select 1 from public.events e
      where e.club_id = p_club_id and e.week_start = v_week.week_start
        and e.status = 'scheduled'),
    'moods', coalesce((
      select jsonb_agg(to_jsonb(m)) from public.weekly_moods m where m.week_id = v_week.id),
      '[]'::jsonb),
    -- Upcoming events (next 14 days) I haven't answered yet.
    'rsvp_pending', coalesce((
      select jsonb_agg(jsonb_build_object('id', e.id, 'title', e.title, 'starts_at', e.starts_at)
                       order by e.starts_at)
        from (select * from public.events e
               where e.club_id = p_club_id and e.status = 'scheduled'
                 and e.starts_at > now() and e.starts_at < now() + interval '14 days'
                 and not exists (select 1 from public.event_attendance x
                                  where x.event_id = e.id and x.user_id = v_uid)
               order by e.starts_at limit 5) e),
      '[]'::jsonb),
    -- Open polls (in chats I can see) I haven't voted in.
    'polls_pending', coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'question', p.question,
                                          'channel_id', p.channel_id, 'slug', c.slug,
                                          'kind', c.kind, 'event_id', p.event_id)
                       order by p.created_at desc)
        from (select * from public.polls p
               where p.club_id = p_club_id and p.resolved_at is null
                 and (p.closes_at is null or p.closes_at > now())
                 and not exists (select 1 from public.poll_votes v
                                  where v.poll_id = p.id and v.user_id = v_uid)
               order by p.created_at desc limit 5) p
        left join public.chat_channels c on c.id = p.channel_id),
      '[]'::jsonb),
    -- Birthdays today and in the next 7 days (29 February counts on 28 February).
    'birthdays', coalesce((
      select jsonb_agg(jsonb_build_object('user_id', b.id, 'days', b.days) order by b.days)
        from (select p.id,
                     (case when nb >= v_today then nb else (p.birthday + make_interval(
                        years => extract(year from v_today)::int + 1
                                 - extract(year from p.birthday)::int))::date end) - v_today as days
                from public.profiles p
                join public.club_members m on m.user_id = p.id
                cross join lateral (select (p.birthday + make_interval(
                        years => extract(year from v_today)::int
                                 - extract(year from p.birthday)::int))::date as nb) n
               where m.club_id = p_club_id and m.status in ('active', 'paused')
                 and p.birthday is not null) b
       where b.days between 0 and 7),
      '[]'::jsonb)
  );
end;
$$;

-- ---------------------------------------------------------------- search

create function public.search_messages(p_club_id uuid, p_query text, p_channel_id uuid default null)
returns table (id uuid, channel_id uuid, sender_id uuid, body text, created_at timestamptz)
language sql
stable
security invoker
set search_path = ''
as $$
  select m.id, m.channel_id, m.sender_id, m.body, m.created_at
    from public.chat_messages m
   where length(btrim(coalesce(p_query, ''))) >= 2
     and m.club_id = p_club_id
     and (p_channel_id is null or m.channel_id = p_channel_id)
     and m.kind = 'user' and m.deleted_at is null
     and m.body ilike '%' || replace(replace(replace(btrim(p_query), '\', '\\'), '%', '\%'), '_', '\_') || '%'
   order by m.created_at desc
   limit 50;
$$;

-- ---------------------------------------------------------------- pinned messages

alter table public.chat_messages
  add column pinned_at timestamptz,
  add column pinned_by uuid references auth.users (id) on delete set null;

grant select (pinned_at, pinned_by) on public.chat_messages to authenticated;

create index chat_messages_pinned_idx on public.chat_messages (channel_id, pinned_at desc)
  where pinned_at is not null;

create function public.set_message_pin(p_message_id uuid, p_pinned boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_msg     public.chat_messages;
  v_channel public.chat_channels;
begin
  select * into v_msg from public.chat_messages where id = p_message_id;
  if v_msg.id is null or not coalesce(public.can_see_channel(v_msg.channel_id), false) then
    raise exception 'Message not found' using errcode = 'P0001';
  end if;
  if v_msg.deleted_at is not null or v_msg.kind <> 'user' then
    raise exception 'This message can''t be pinned' using errcode = 'P0001';
  end if;
  select * into v_channel from public.chat_channels where id = v_msg.channel_id;
  if v_channel.is_archived then
    raise exception 'This channel is archived' using errcode = 'P0001';
  end if;

  if coalesce(p_pinned, false) then
    update public.chat_messages set pinned_at = clock_timestamp(), pinned_by = v_uid
     where id = v_msg.id and pinned_at is null;
    -- At most 5 per chat: the oldest pin drops off.
    update public.chat_messages set pinned_at = null, pinned_by = null
     where id in (select x.id from public.chat_messages x
                   where x.channel_id = v_msg.channel_id and x.pinned_at is not null
                   order by x.pinned_at desc offset 5);
  else
    update public.chat_messages set pinned_at = null, pinned_by = null where id = v_msg.id;
  end if;
end;
$$;

-- ---------------------------------------------------------------- undo ending a status

create function public.reopen_out(p_status_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.out_statuses set ended_at = null
   where id = p_status_id and user_id = (select auth.uid())
     and ended_at is not null and ended_at > now() - interval '5 minutes'
     and until > now();
  if not found then
    raise exception 'It can''t be brought back any more' using errcode = 'P0001';
  end if;
end;
$$;

-- ---------------------------------------------------------------- stacked chat pushes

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
  -- "I'm out" / "I'm free" posts: everyone already gets the spontaneous push.
  if coalesce(current_setting('gg.out_status', true), '') = 'on' then
    return new;
  end if;
  select * into v_channel from public.chat_channels where id = new.channel_id;
  if v_channel.kind = 'announcements' then
    return new;
  end if;
  v_sender := coalesce(public.member_short_name(new.sender_id), 'Someone');

  -- One notification per chat (same tag): with more unread it says how many, and shows
  -- who wrote the latest one.
  insert into public.notification_deliveries (club_id, user_id, chat_message_id, collapse_key, title, body, url)
  select new.club_id, r.user_id, new.id, 'chat:' || replace(new.channel_id::text, '-', ''),
         case
           when r.unread > 1 and v_channel.kind = 'direct' then
             v_sender || ' · ' || public.count_label(r.unread) || ' new messages'
           when r.unread > 1 then
             v_channel.name || ' · ' || public.count_label(r.unread) || ' new messages'
           when v_channel.kind = 'direct' then v_sender || ' wrote you'
           else v_sender || ' wrote in ' || v_channel.name
         end,
         left(case when r.unread > 1 and v_channel.kind <> 'direct'
                   then v_sender || ': ' || public.message_preview(new)
                   else public.message_preview(new) end, 200),
         '/chat/' || v_channel.slug
  from (
    select m.user_id,
           (select count(*) from (
              select 1 from public.chat_messages x
               where x.channel_id = new.channel_id and x.kind = 'user' and x.deleted_at is null
                 and x.sender_id is distinct from m.user_id
                 and x.created_at > coalesce((select rs.last_read_at from public.chat_read_states rs
                                               where rs.channel_id = new.channel_id
                                                 and rs.user_id = m.user_id), '-infinity')
               limit 100) c) as unread
      from public.club_members m
     where m.club_id = new.club_id and m.status = 'active'
       and m.user_id = any (public.channel_audience(new.channel_id))
       and m.user_id is distinct from new.sender_id
       and not (m.user_id = any (new.mentions))
       -- Replied-to person: gets "X replied to you" from send_message instead.
       and m.user_id is distinct from (select rm.sender_id from public.chat_messages rm where rm.id = new.reply_to)
       and public.wants_push(m.user_id, 'chat_message')
       and not exists (select 1 from public.chat_channel_members cm
                       where cm.channel_id = new.channel_id and cm.user_id = m.user_id and cm.muted)
       and not exists (select 1 from public.chat_read_states rs
                       where rs.channel_id = new.channel_id and rs.user_id = m.user_id
                         and rs.last_read_at >= now() - interval '30 seconds')
  ) r
  on conflict do nothing;
  return new;
end;
$$;

create function public.count_label(p_n bigint)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when p_n >= 100 then '99+' else p_n::text end;
$$;

-- ---------------------------------------------------------------- notification buttons

alter table public.push_action_tokens drop constraint push_action_tokens_action_check;
alter table public.push_action_tokens add constraint push_action_tokens_action_check
  check (action in ('going', 'not_going', 'react', 'read', 'repeat_week', 'coming', 'cant'));

create or replace function public.push_actions_for(p_delivery public.notification_deliveries)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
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
      jsonb_build_object('action', 'read', 'title', 'Mark read',
                         'token', public.new_push_action(p_delivery.user_id, 'read', v_msg.id)));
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

create or replace function public.run_push_action(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_t   public.push_action_tokens;
  v_msg public.chat_messages;
  v_old text[];
begin
  select * into v_t from public.push_action_tokens
   where token_hash = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex')
     and expires_at > now();
  if v_t.token_hash is null then
    raise exception 'This button has expired' using errcode = 'P0001';
  end if;
  v_old := public.act_as_user(v_t.user_id);
  begin
    case v_t.action
      when 'going' then perform public.set_rsvp(v_t.target_id, 'attending');
      when 'not_going' then perform public.set_rsvp(v_t.target_id, 'not_attending');
      when 'react' then perform public.set_reaction(v_t.target_id, '👍');
      when 'read' then
        select * into v_msg from public.chat_messages where id = v_t.target_id;
        if v_msg.id is not null then
          perform public.mark_channel_read(v_msg.channel_id, v_msg.created_at);
        end if;
      when 'repeat_week' then perform public.repeat_last_week(v_t.target_id);
      when 'coming' then perform public.respond_out(v_t.target_id, 'coming');
      when 'cant' then perform public.respond_out(v_t.target_id, 'cant');
    end case;
  exception when others then
    perform public.stop_acting(v_old);
    raise;
  end;
  perform public.stop_acting(v_old);
  update public.push_action_tokens set used_at = now() where token_hash = v_t.token_hash;
  return jsonb_build_object('ok', true, 'action', v_t.action);
end;
$$;

-- ---------------------------------------------------------------- privileges

revoke all on function public.repeat_last_week(uuid) from public, anon;
revoke all on function public.home_week(uuid) from public, anon;
revoke all on function public.search_messages(uuid, text, uuid) from public, anon;
revoke all on function public.set_message_pin(uuid, boolean) from public, anon;
revoke all on function public.reopen_out(uuid) from public, anon;
revoke all on function public.chat_enqueue_push() from public, anon, authenticated;
revoke all on function public.count_label(bigint) from public, anon, authenticated;
revoke all on function public.push_actions_for(public.notification_deliveries) from public, anon, authenticated;
revoke all on function public.run_push_action(text) from public, anon, authenticated;

grant execute on function public.repeat_last_week(uuid) to authenticated;
grant execute on function public.home_week(uuid) to authenticated;
grant execute on function public.search_messages(uuid, text, uuid) to authenticated;
grant execute on function public.set_message_pin(uuid, boolean) to authenticated;
grant execute on function public.reopen_out(uuid) to authenticated;
