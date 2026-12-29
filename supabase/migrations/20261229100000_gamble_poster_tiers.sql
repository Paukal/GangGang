-- Gamble surprises, corrected: the person betting wins or loses exactly what they bet.
-- The tiers (1-5 → 1, 6-10 → 2, 11-15 → 3 …) are for the poster: that's what they win
-- when someone guesses wrong, or lose when someone guesses right.

-- ------------------------------------------------------------------ betting

create or replace function public.place_gamble_bet(p_message_id uuid, p_choice smallint, p_stake integer)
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
  v_tier   integer;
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

  -- You win or lose what you bet; the poster gets 1 point per started 5 of it.
  v_payout := p_stake;
  v_tier := ceil(p_stake / 5.0)::int;
  insert into public.chat_gamble_bets (message_id, user_id, club_id, choice, stake, won, payout)
  values (v_g.message_id, v_uid, v_g.club_id, p_choice, p_stake, p_choice = v_g.correct, v_payout)
  returning * into v_bet;
  insert into public.points_ledger (club_id, user_id, kind, delta, points, source, reason, created_by)
  values (v_g.club_id, v_uid, 'gamble', case when v_bet.won then 1 else -1 end, v_payout, 'auto',
          case when v_bet.won then 'Won a gamble surprise' else 'Lost a gamble surprise' end, v_uid);
  if v_msg.sender_id is not null then
    insert into public.points_ledger (club_id, user_id, kind, delta, points, source, reason, created_by)
    values (v_g.club_id, v_msg.sender_id, 'gamble', case when v_bet.won then -1 else 1 end, v_tier, 'auto',
            case when v_bet.won then 'Someone guessed your gamble surprise'
                 else 'Someone missed your gamble surprise' end, v_uid);
    v_name := public.member_short_name(v_uid);
    perform public.enqueue_notifications(
      v_g.club_id, array[v_msg.sender_id], 'points',
      case when v_bet.won then v_name || ' guessed your gamble 🎲 · −' || v_tier
                               || case when v_tier = 1 then ' point' else ' points' end
           else v_name || ' missed your gamble 🎲 · +' || v_tier
                || case when v_tier = 1 then ' point' else ' points' end end,
      left(v_g.question, 120),
      '/chat/' || (select c.slug from public.chat_channels c where c.id = v_g.channel_id),
      'gamble:' || v_g.message_id || ':' || v_uid);
  end if;
  return v_bet;
end;
$$;

-- ------------------------------------------------------------------ fix bets placed under 8.8.0

-- Bets placed with the wrong rule have payout <> stake (older bets were backfilled to stake).
-- Top up the difference for both sides, then store the right payout.
insert into public.points_ledger (club_id, user_id, kind, delta, points, source, reason)
select b.club_id, b.user_id, 'gamble', case when b.won then 1 else -1 end, b.stake - b.payout, 'auto',
       case when b.won then 'Gamble surprise correction (won)' else 'Gamble surprise correction (lost)' end
  from public.chat_gamble_bets b
 where b.payout <> b.stake and b.stake > b.payout;

insert into public.points_ledger (club_id, user_id, kind, delta, points, source, reason)
select b.club_id, m.sender_id, 'gamble', case when b.won then -1 else 1 end,
       ceil(b.stake / 5.0)::int - 1, 'auto',
       case when b.won then 'Gamble surprise correction (guessed)' else 'Gamble surprise correction (missed)' end
  from public.chat_gamble_bets b
  join public.chat_messages m on m.id = b.message_id
 where b.payout <> b.stake and m.sender_id is not null and b.stake > 5;

update public.chat_gamble_bets set payout = stake where payout <> stake;

-- ------------------------------------------------------------------ privileges

revoke all on function public.place_gamble_bet(uuid, smallint, integer) from public, anon;
grant execute on function public.place_gamble_bet(uuid, smallint, integer) to authenticated;
