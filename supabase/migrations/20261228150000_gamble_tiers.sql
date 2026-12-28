-- Gamble surprises, round 2:
-- * No 20-point cap: bet any number of points up to what you have.
-- * Tiered payout: a bet of 1-5 wins or loses 1 point, 6-10 → 2, 11-15 → 3, … (ceil(bet / 5)).
--   Stored per bet in `payout` (older bets paid their full stake, so they keep payout = stake).
-- * Results are shared: once you're done with a gamble (you bet on it, opened it, sent it or set
--   it) you see everyone's bets and how many points each won or lost. Before that you only see
--   how many people bet, since the results would give the answer away.
-- * With 0 points you can still open one for free (unchanged).

alter table public.chat_gamble_bets drop constraint chat_gamble_bets_stake_check;
alter table public.chat_gamble_bets add constraint chat_gamble_bets_stake_check
  check (stake between 1 and 1000000);
alter table public.chat_gamble_bets add column payout integer;
update public.chat_gamble_bets set payout = stake;
alter table public.chat_gamble_bets alter column payout set not null;
alter table public.chat_gamble_bets add constraint chat_gamble_bets_payout_check
  check (payout between 1 and 1000000);

-- A gamble can now move more than 100 points at once.
alter table public.points_ledger drop constraint points_ledger_points_check;
alter table public.points_ledger add constraint points_ledger_points_check
  check (points between 0 and 1000000);

-- ------------------------------------------------------------------ who sees the results

create function public.can_see_gamble_bets(p_message_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.chat_gambles g
      join public.chat_messages m on m.id = g.message_id
     where g.message_id = p_message_id
       and coalesce(public.can_see_channel(g.channel_id), false)
       and (g.created_by = (select auth.uid())
            or m.sender_id = (select auth.uid())
            or exists (select 1 from public.chat_gamble_bets b
                        where b.message_id = g.message_id and b.user_id = (select auth.uid()))
            or exists (select 1 from public.chat_gamble_opens o
                        where o.message_id = g.message_id and o.user_id = (select auth.uid()))));
$$;

drop policy "own or the gamble's creator" on public.chat_gamble_bets;
create policy "own, or everyone's once you're done with it" on public.chat_gamble_bets
  for select to authenticated using (
    user_id = (select auth.uid()) or public.can_see_gamble_bets(message_id));

-- How many people bet on each gamble (shown before you bet; no results).
create function public.gamble_bet_counts(p_message_ids uuid[])
returns table (message_id uuid, bets integer)
language sql
stable
security definer
set search_path = ''
as $$
  select b.message_id, count(*)::int
    from public.chat_gamble_bets b
    join public.chat_gambles g on g.message_id = b.message_id
   where b.message_id = any (p_message_ids[1:200])
     and coalesce(public.can_see_channel(g.channel_id), false)
   group by b.message_id;
$$;

-- ------------------------------------------------------------------ betting

drop function public.place_gamble_bet(uuid, smallint, integer);
create function public.place_gamble_bet(p_message_id uuid, p_choice smallint, p_stake integer)
returns public.chat_gamble_bets
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_g      public.chat_gambles;
  v_msg    public.chat_messages;
  v_points integer;
  v_payout integer;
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
  if p_stake is null or p_stake < 1 then
    raise exception 'Bet at least 1 point' using errcode = 'P0001';
  end if;
  if p_stake > 1000000 then
    raise exception 'Bet at most 1,000,000 points' using errcode = 'P0001';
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

  v_payout := ceil(p_stake / 5.0)::int;
  insert into public.chat_gamble_bets (message_id, user_id, club_id, choice, stake, won, payout)
  values (v_g.message_id, v_uid, v_g.club_id, p_choice, p_stake, p_choice = v_g.correct, v_payout)
  returning * into v_bet;
  insert into public.points_ledger (club_id, user_id, kind, delta, points, source, reason, created_by)
  values (v_g.club_id, v_uid, 'gamble', case when v_bet.won then 1 else -1 end, v_payout, 'auto',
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
$$;

-- ------------------------------------------------------------------ privileges

revoke all on function public.can_see_gamble_bets(uuid) from public, anon;
revoke all on function public.gamble_bet_counts(uuid[]) from public, anon;
revoke all on function public.place_gamble_bet(uuid, smallint, integer) from public, anon;
grant execute on function public.can_see_gamble_bets(uuid) to authenticated;
grant execute on function public.gamble_bet_counts(uuid[]) to authenticated;
grant execute on function public.place_gamble_bet(uuid, smallint, integer) to authenticated;
