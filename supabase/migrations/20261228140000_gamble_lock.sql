-- Gamble surprises stay locked until you bet: the photo file itself can only be loaded by the
-- sender, whoever set the question, people who bet, and people who opened it for free with
-- 0 points (now recorded, so they can't bet afterwards knowing the answer).

create table public.chat_gamble_opens (
  message_id uuid not null references public.chat_messages (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  club_id    uuid not null references public.clubs (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (message_id, user_id)
);
create trigger chat_gamble_opens_updated_at before update on public.chat_gamble_opens
  for each row execute function public.set_updated_at();
alter table public.chat_gamble_opens enable row level security;
create policy "own free opens" on public.chat_gamble_opens
  for select to authenticated using (user_id = (select auth.uid()));
grant select on public.chat_gamble_opens to authenticated;

-- Open a gamble without betting: only when you have 0 points to bet.
create function public.open_gamble_free(p_message_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_g      public.chat_gambles;
  v_msg    public.chat_messages;
  v_points integer;
begin
  select * into v_g from public.chat_gambles where message_id = p_message_id;
  select * into v_msg from public.chat_messages where id = p_message_id;
  if v_uid is null or v_g.message_id is null or v_msg.id is null or v_msg.deleted_at is not null
     or not coalesce(public.can_see_channel(v_g.channel_id), false) then
    raise exception 'This surprise is gone' using errcode = 'P0001';
  end if;
  if v_msg.sender_id = v_uid or v_g.created_by = v_uid
     or exists (select 1 from public.chat_gamble_bets b where b.message_id = p_message_id and b.user_id = v_uid) then
    return;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('points-spend:' || v_uid, 0));
  select s.points into v_points from public.club_scores_internal(v_g.club_id) s where s.user_id = v_uid;
  if coalesce(v_points, 0) > 0 then
    raise exception 'You have points: place a bet to open it' using errcode = 'P0001';
  end if;
  insert into public.chat_gamble_opens (message_id, user_id, club_id)
  values (p_message_id, v_uid, v_g.club_id)
  on conflict do nothing;
end;
$$;

CREATE OR REPLACE FUNCTION public.place_gamble_bet(p_message_id uuid, p_choice smallint, p_stake integer)
 RETURNS chat_gamble_bets
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid    uuid := (select auth.uid());
  v_g      public.chat_gambles;
  v_msg    public.chat_messages;
  v_points integer;
  v_bet    public.chat_gamble_bets;
  v_name   text;
begin
  select * into v_g from public.chat_gambles where message_id = p_message_id;
  select * into v_msg from public.chat_messages where id = p_message_id;
  if v_g.message_id is null or v_msg.id is null or v_msg.deleted_at is not null
     or not coalesce(public.can_see_channel(v_g.channel_id), false) then
    raise exception 'This surprise is gone' using errcode = 'P0001';
  end if;
  if v_msg.sender_id = v_uid then
    raise exception 'You can''t bet on your own surprise' using errcode = 'P0001';
  end if;
  if p_choice is null or p_choice not in (1, 2) then
    raise exception 'Pick red or black' using errcode = 'P0001';
  end if;
  if p_stake is null or p_stake not between 1 and 20 then
    raise exception 'Bet 1 to 20 points' using errcode = 'P0001';
  end if;
  -- Serialised per person so two quick bets can't both spend the same points.
  perform pg_advisory_xact_lock(hashtextextended('points-spend:' || v_uid, 0));
  if exists (select 1 from public.chat_gamble_bets b where b.message_id = v_g.message_id and b.user_id = v_uid) then
    raise exception 'You already bet on this one' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.chat_gamble_opens o where o.message_id = v_g.message_id and o.user_id = v_uid) then
    raise exception 'You already opened this one for free' using errcode = 'P0001';
  end if;
  select s.points into v_points from public.club_scores_internal(v_g.club_id) s where s.user_id = v_uid;
  if coalesce(v_points, 0) < p_stake then
    raise exception 'You only have % points', coalesce(v_points, 0) using errcode = 'P0001';
  end if;

  insert into public.chat_gamble_bets (message_id, user_id, club_id, choice, stake, won)
  values (v_g.message_id, v_uid, v_g.club_id, p_choice, p_stake, p_choice = v_g.correct)
  returning * into v_bet;
  insert into public.points_ledger (club_id, user_id, kind, delta, points, source, reason, created_by)
  values (v_g.club_id, v_uid, 'gamble', case when v_bet.won then 1 else -1 end, p_stake, 'auto',
          case when v_bet.won then 'Won a gamble surprise' else 'Lost a gamble surprise' end, v_uid);
  if v_msg.sender_id is not null then
    insert into public.points_ledger (club_id, user_id, kind, delta, points, source, reason, created_by)
    values (v_g.club_id, v_msg.sender_id, 'gamble', case when v_bet.won then -1 else 1 end, 1, 'auto',
            case when v_bet.won then 'Someone guessed your gamble surprise'
                 else 'Someone missed your gamble surprise' end, v_uid);
    v_name := public.member_short_name(v_uid);
    perform public.enqueue_notifications(
      v_g.club_id, array[v_msg.sender_id], 'points',
      case when v_bet.won then v_name || ' guessed your gamble 🎲 · −1 point'
           else v_name || ' missed your gamble 🎲 · +1 point' end,
      left(v_g.question, 120),
      '/chat/' || (select c.slug from public.chat_channels c where c.id = v_g.channel_id),
      'gamble:' || v_g.message_id || ':' || v_uid);
  end if;
  return v_bet;
end;
$function$;

CREATE OR REPLACE FUNCTION public.can_access_chat_photo(p_name text, p_write boolean)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_parts   text[] := storage.foldername(p_name);
  v_channel uuid;
begin
  if coalesce(array_length(v_parts, 1), 0) < 3
     or v_parts[1] !~ '^[0-9a-f-]{36}$' or v_parts[2] !~ '^[0-9a-f-]{36}$' then
    return false;
  end if;
  v_channel := v_parts[2]::uuid;
  if not exists (select 1 from public.chat_channels c
                 where c.id = v_channel and c.club_id = v_parts[1]::uuid)
     or not coalesce(public.can_see_channel(v_channel), false) then
    return false;
  end if;
  if p_write then
    return v_parts[3] = (select auth.uid())::text
       and not exists (select 1 from public.chat_channels c where c.id = v_channel and c.is_archived);
  end if;
  -- Gamble surprises: only their sender, whoever set the question, people who bet on it, and
  -- people who opened it for free (0 points). Nobody else can load the photo before betting.
  if exists (select 1 from public.chat_messages m join public.chat_gambles g on g.message_id = m.id
              where m.channel_id = v_channel
                and m.photos @> jsonb_build_array(jsonb_build_object('path', p_name))) then
    return exists (
      select 1 from public.chat_messages m join public.chat_gambles g on g.message_id = m.id
       where m.channel_id = v_channel
         and m.photos @> jsonb_build_array(jsonb_build_object('path', p_name))
         and (m.sender_id = (select auth.uid()) or g.created_by = (select auth.uid())
              or exists (select 1 from public.chat_gamble_bets b
                          where b.message_id = m.id and b.user_id = (select auth.uid()))
              or exists (select 1 from public.chat_gamble_opens o
                          where o.message_id = m.id and o.user_id = (select auth.uid()))));
  end if;
  -- Hidden photos: only their sender, or someone who opened it in the last 2 minutes.
  if exists (select 1 from public.chat_messages m
              where m.channel_id = v_channel and m.view_once
                and m.photos @> jsonb_build_array(jsonb_build_object('path', p_name))) then
    return exists (
      select 1 from public.chat_messages m
       where m.channel_id = v_channel and m.view_once
         and m.photos @> jsonb_build_array(jsonb_build_object('path', p_name))
         and (m.sender_id = (select auth.uid())
              or exists (select 1 from public.chat_hidden_views v
                          where v.message_id = m.id and v.user_id = (select auth.uid())
                            and v.opened_at > now() - interval '2 minutes')));
  end if;
  return true;
end;
$function$;

revoke all on function public.open_gamble_free(uuid) from public, anon;
grant execute on function public.open_gamble_free(uuid) to authenticated;
revoke all on function public.place_gamble_bet(uuid, smallint, integer) from public, anon;
grant execute on function public.place_gamble_bet(uuid, smallint, integer) to authenticated;
revoke all on function public.can_access_chat_photo(text, boolean) from public, anon;
grant execute on function public.can_access_chat_photo(text, boolean) to authenticated;
