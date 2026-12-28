-- Retire the plaintext photo RPC. In particular its legacy retry path must
-- never attach a new question to a previously accepted encrypted message.
revoke all on function public.send_gamble(uuid,jsonb,text,text,text,smallint,uuid,uuid)
  from public, anon, authenticated;

-- Only the question, options and scoring answer remain server-side as in 8.7.
-- The photo and caption use normal sealed upload, membership and delivery.
-- Run on INSERT, never on a retry. The per-member count, game and message
-- either commit together or all roll back (including a changed rule).
create function chat_private.insert_sealed_gamble()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := nullif(current_setting('gg.sealed_request', true), '')::jsonb;
  v_game jsonb := nullif(v_request->'gamble', 'null'::jsonb);
  v_rule public.gift_photo_members;
begin
  if (v_request->>'photo')::boolean and not new.view_once
     and exists (select 1 from public.chat_channels c where c.id = new.channel_id and c.kind <> 'direct') then
    update public.gift_photo_members g set gamble_count = g.gamble_count + 1
     where g.club_id = new.club_id and g.user_id = new.sender_id and g.gamble_every is not null
    returning * into v_rule;
    if v_rule.user_id is not null and v_rule.gamble_count % v_rule.gamble_every = 0 and (
        v_rule.gamble_question is distinct from btrim(v_game->>'question')
        or v_rule.gamble_option_a is distinct from btrim(v_game->>'option_a')
        or v_rule.gamble_option_b is distinct from btrim(v_game->>'option_b')) then
      raise exception 'This photo is a gamble surprise: pick the right answer first' using errcode = 'P7601';
    end if;
  end if;
  if v_game is not null then
    if not new.gift or new.view_once or not (new.payload ? 'visual')
       or jsonb_typeof(v_game->'question') is distinct from 'string'
       or jsonb_typeof(v_game->'option_a') is distinct from 'string'
       or jsonb_typeof(v_game->'option_b') is distinct from 'string'
       or jsonb_typeof(v_game->'correct') is distinct from 'number'
       or v_game->>'correct' not in ('1','2') then
      raise exception 'Invalid gamble surprise' using errcode = '22023';
    end if;
    perform public.gamble_validate(v_game->>'question', v_game->>'option_a', v_game->>'option_b',
                                   (v_game->>'correct')::smallint);
    insert into public.chat_gambles (message_id, club_id, channel_id, question, option_a, option_b, correct, created_by)
      values (new.id, new.club_id, new.channel_id, btrim(v_game->>'question'), btrim(v_game->>'option_a'),
              btrim(v_game->>'option_b'), (v_game->>'correct')::smallint, new.sender_id);
  end if;
  return null;
end;
$$;
revoke all on function chat_private.insert_sealed_gamble() from public, anon, authenticated;
create trigger chat_messages_sealed_gamble after insert on public.chat_messages
  for each row when (new.payload ? 'visual' and new.payload ? 'sealed')
  execute function chat_private.insert_sealed_gamble();

-- A deleted, expired or no-longer-visible message cannot expose its game,
-- even to a previous bettor or a moderator outside a private room.
create policy "games require a visible message" on public.chat_gambles
  as restrictive for select to authenticated using (exists (
    select 1 from public.chat_messages m where m.id = chat_gambles.message_id
      and m.deleted_at is null
      and chat_private.can_read_sealed(m.channel_id, m.created_at, m.expires_at)
  ));
create policy "bets require a visible game" on public.chat_gamble_bets
  as restrictive for select to authenticated using (exists (
    select 1 from public.chat_gambles g where g.message_id = chat_gamble_bets.message_id
  ));

create policy "free opens require a visible game" on public.chat_gamble_opens
  as restrictive for select to authenticated using (exists (
    select 1 from public.chat_gambles g where g.message_id = chat_gamble_opens.message_id
  ));

-- Admins: turn any photo (or surprise) into a gamble (they pick the right answer).
create or replace function public.set_message_gamble(
  p_message_id uuid, p_question text, p_option_a text, p_option_b text, p_correct smallint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_msg public.chat_messages;
begin
  select * into v_msg from public.chat_messages where id = p_message_id for update;
  if v_msg.id is null or not coalesce(public.is_club_admin(v_msg.club_id), false)
     or not chat_private.can_read_sealed(v_msg.channel_id, v_msg.created_at, v_msg.expires_at)
     or not coalesce(public.can_see_channel(v_msg.channel_id), false) then
    raise exception 'Only admins can make gamble surprises' using errcode = '42501';
  end if;
  if v_msg.deleted_at is not null or v_msg.view_once or v_msg.expires_at is not null
     or (v_msg.photos = '[]'::jsonb and not (v_msg.payload ? 'visual'))
     or v_msg.photos @> '[{"kind":"audio"}]' then
    raise exception 'Only photos and videos can be gamble surprises' using errcode = 'P0001';
  end if;
  perform public.gamble_validate(p_question, p_option_a, p_option_b, p_correct);
  if exists (select 1 from public.chat_gamble_bets b where b.message_id = v_msg.id) then
    raise exception 'People have already bet on this one' using errcode = 'P0001';
  end if;
  insert into public.chat_gambles (message_id, club_id, channel_id, question, option_a, option_b, correct, created_by)
  values (v_msg.id, v_msg.club_id, v_msg.channel_id, btrim(p_question), btrim(p_option_a),
          btrim(p_option_b), p_correct, (select auth.uid()))
  on conflict (message_id) do nothing;
  -- The first question may already be on a player's screen before any bets
  -- arrive. A stale conversion dialog must never change the choices or correct answer.
  if not found then
    raise exception 'This photo is already a gamble surprise' using errcode = 'P0001';
  end if;
  -- Also tells open chats (realtime) to reload it.
  update public.chat_messages set gift = true where id = v_msg.id;
end;
$$;

-- The right answer, for whoever set it (the poster, or the admin who made it a gamble).
create or replace function public.gamble_answer(p_message_id uuid)
returns smallint
language sql
stable
security definer
set search_path = ''
as $$
  select g.correct from public.chat_gambles g
    join public.chat_messages m on m.id = g.message_id
   where g.message_id = p_message_id
     and m.deleted_at is null
     and chat_private.can_read_sealed(m.channel_id, m.created_at, m.expires_at)
     and coalesce(public.can_see_channel(g.channel_id), false)
     and g.created_by = (select auth.uid());
$$;

create function chat_private.check_gamble_delivery(v_msg public.chat_messages, v_uid uuid)
returns void language plpgsql stable set search_path = '' as $$
begin
  -- Current membership alone cannot make an earlier delivery readable. The
  -- client also checks it can open the envelope before offering the bet.
  if v_msg.payload ? 'sealed' then
    begin
      if not coalesce((convert_from(chat_private.history_payload(v_msg.payload->>'sealed'), 'UTF8')::jsonb
            #> '{boxes,recipients}') @> jsonb_build_array(
              jsonb_build_object('header', jsonb_build_object('user', v_uid))), false) then
        raise exception 'This surprise was not shared with you' using errcode = 'P0001';
      end if;
    exception when data_exception or program_limit_exceeded then
      raise exception 'This surprise is unavailable' using errcode = 'P0001';
    end;
  end if;
end;
$$;
revoke all on function chat_private.check_gamble_delivery(public.chat_messages,uuid)
  from public, anon, authenticated;

-- Free opening and betting use the same lock before checking previous
-- decisions and the available balance, including simultaneous browser tabs.
create or replace function public.open_gamble_free(p_message_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_g public.chat_gambles;
  v_msg public.chat_messages;
  v_points integer;
begin
  select * into v_msg from public.chat_messages where id = p_message_id for share;
  select * into v_g from public.chat_gambles where message_id = p_message_id;
  if v_uid is null or v_g.message_id is null or v_msg.id is null or v_msg.deleted_at is not null
     or not chat_private.can_read_sealed(v_msg.channel_id, v_msg.created_at, v_msg.expires_at)
     or not coalesce(public.can_see_channel(v_g.channel_id), false) then
    raise exception 'This surprise is gone' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('points-spend:' || v_uid, 0));
  if chat_private.can_open_gamble(v_msg.id, v_msg.sender_id, v_g.created_by) then
    return;
  end if;
  perform chat_private.check_gamble_delivery(v_msg, v_uid);
  select s.points into v_points from public.club_scores_internal(v_g.club_id) s where s.user_id = v_uid;
  if coalesce(v_points, 0) > 0 then
    raise exception 'You have points: place a bet to open it' using errcode = 'P0001';
  end if;
  insert into public.chat_gamble_opens (message_id, user_id, club_id)
    values (p_message_id, v_uid, v_g.club_id)
    on conflict do nothing;
end;
$$;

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
  v_bet    public.chat_gamble_bets;
  v_name   text;
begin
  -- Serialize the first bet against a moderator changing the question.
  select * into v_msg from public.chat_messages where id = p_message_id for share;
  select * into v_g from public.chat_gambles where message_id = p_message_id;
  if v_g.message_id is null or v_msg.id is null or v_msg.deleted_at is not null
     or not chat_private.can_read_sealed(v_msg.channel_id, v_msg.created_at, v_msg.expires_at)
     or not coalesce(public.can_see_channel(v_g.channel_id), false) then
    raise exception 'This surprise is gone' using errcode = 'P0001';
  end if;
  if v_msg.sender_id = v_uid or v_g.created_by = v_uid then
    raise exception 'You can''t bet on your own surprise' using errcode = 'P0001';
  end if;
  perform chat_private.check_gamble_delivery(v_msg, v_uid);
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
      case when v_msg.payload ? 'sealed' then 'Gamble surprise' else left(v_g.question, 120) end,
      '/chat/' || (select c.slug from public.chat_channels c where c.id = v_g.channel_id),
      'gamble:' || v_g.message_id || ':' || v_uid);
  end if;
  return v_bet;
end;
$$;

revoke all on function public.set_message_gamble(uuid,text,text,text,smallint),
  public.open_gamble_free(uuid), public.gamble_answer(uuid), public.place_gamble_bet(uuid,smallint,integer) from public, anon;
grant execute on function public.set_message_gamble(uuid,text,text,text,smallint),
  public.open_gamble_free(uuid), public.gamble_answer(uuid), public.place_gamble_bet(uuid,smallint,integer) to authenticated;
