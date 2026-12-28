-- 8.7: gamble surprises, cheaper paid edits (2 points) and check-ins every 2 hours.

-- ── Gamble surprises ──────────────────────────────────────────────────────────────────────
-- A wrapped photo with a red/black question. Members bet 1-20 points (never more than they
-- have): win +stake, lose −stake. The poster gets +1 for each wrong guess, −1 for each right one.
-- The "every N photos" rule: an admin writes the question on the member's profile; when that
-- photo comes up, the member picks the right answer before sending (admins never see it).
create table public.chat_gambles (
  message_id uuid primary key references public.chat_messages (id) on delete cascade,
  club_id    uuid not null references public.clubs (id) on delete cascade,
  channel_id uuid not null references public.chat_channels (id) on delete cascade,
  question   text not null check (char_length(question) between 1 and 200),
  option_a   text not null check (char_length(option_a) between 1 and 40),
  option_b   text not null check (char_length(option_b) between 1 and 40),
  correct    smallint not null check (correct in (1, 2)),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index chat_gambles_channel_idx on public.chat_gambles (channel_id);
create trigger chat_gambles_updated_at before update on public.chat_gambles
  for each row execute function public.set_updated_at();
alter table public.chat_gambles enable row level security;
create policy "channel members read" on public.chat_gambles
  for select to authenticated using (public.can_see_channel(channel_id));
-- The right answer stays on the server: clients can't select `correct` (see gamble_answer()).
grant select (message_id, club_id, channel_id, question, option_a, option_b, created_by, created_at, updated_at)
  on public.chat_gambles to authenticated;

create table public.chat_gamble_bets (
  message_id uuid not null references public.chat_gambles (message_id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  club_id    uuid not null references public.clubs (id) on delete cascade,
  choice     smallint not null check (choice in (1, 2)),
  stake      integer not null check (stake between 1 and 20),
  won        boolean not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (message_id, user_id)
);
create trigger chat_gamble_bets_updated_at before update on public.chat_gamble_bets
  for each row execute function public.set_updated_at();
alter table public.chat_gamble_bets enable row level security;
-- Your own bets; whoever set the gamble sees everyone's (a bet shows the answer, so not others).
create policy "own or the gamble's creator" on public.chat_gamble_bets
  for select to authenticated using (
    user_id = (select auth.uid())
    or exists (select 1 from public.chat_gambles g
                where g.message_id = chat_gamble_bets.message_id and g.created_by = (select auth.uid())));
grant select on public.chat_gamble_bets to authenticated;

alter table public.points_ledger drop constraint points_ledger_kind_check;
alter table public.points_ledger add constraint points_ledger_kind_check
  check (kind in ('attended', 'organized', 'failed', 'photo', 'edit', 'gamble', 'nickname'));

-- Admin rule: every Nth photo this member posts in a channel becomes a gamble with the admin's
-- question; the member picks the right answer when sending.
alter table public.gift_photo_members
  add column gamble_every    smallint check (gamble_every is null or gamble_every between 1 and 5),
  add column gamble_count    integer not null default 0,
  add column gamble_question text check (gamble_question is null or char_length(gamble_question) between 1 and 200),
  add column gamble_option_a text check (gamble_option_a is null or char_length(gamble_option_a) between 1 and 40),
  add column gamble_option_b text check (gamble_option_b is null or char_length(gamble_option_b) between 1 and 40),
  add constraint gift_photo_members_gamble_check check (
    (gamble_every is null) = (gamble_question is null)
    and (gamble_every is null) = (gamble_option_a is null)
    and (gamble_every is null) = (gamble_option_b is null));

-- The question waiting for your next channel photo, if the admin rule makes it a gamble. Only
-- the member themselves can ask (it says nothing about the answer).
create function public.my_gamble_turn(p_channel_id uuid)
returns table (question text, option_a text, option_b text)
language sql
stable
security definer
set search_path = ''
as $$
  select g.gamble_question, g.gamble_option_a, g.gamble_option_b
    from public.chat_channels c
    join public.gift_photo_members g on g.club_id = c.club_id and g.user_id = (select auth.uid())
   where c.id = p_channel_id and c.kind <> 'direct'
     and coalesce(public.can_see_channel(c.id), false)
     and g.gamble_every is not null
     and (g.gamble_count + 1) % g.gamble_every = 0;
$$;

create function public.gamble_validate(p_question text, p_a text, p_b text, p_correct smallint)
returns void
language plpgsql
immutable
set search_path = ''
as $$
begin
  if char_length(btrim(coalesce(p_question, ''))) not between 1 and 200 then
    raise exception 'Write a question (up to 200 characters)' using errcode = 'P0001';
  end if;
  if char_length(btrim(coalesce(p_a, ''))) not between 1 and 40
     or char_length(btrim(coalesce(p_b, ''))) not between 1 and 40 then
    raise exception 'Both options need text (up to 40 characters)' using errcode = 'P0001';
  end if;
  if p_correct is null or p_correct not in (1, 2) then
    raise exception 'Pick the correct option' using errcode = 'P0001';
  end if;
end;
$$;

-- Send photos as a gamble surprise (atomic: the photo never shows unwrapped without its question).
create function public.send_gamble(
  p_channel_id uuid, p_photos jsonb, p_question text, p_option_a text, p_option_b text,
  p_correct smallint, p_client_id uuid default null, p_reply_to uuid default null)
returns public.chat_messages
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_msg  public.chat_messages;
  v_rule public.gift_photo_members;
  v_q    text := p_question;
  v_a    text := p_option_a;
  v_b    text := p_option_b;
begin
  -- A photo-only gamble in a channel counts toward the admin's "every N photos" rule; on its
  -- turn the question is the admin's (the sender only picks the answer).
  if p_photos is not null and jsonb_typeof(p_photos) = 'array' and jsonb_array_length(p_photos) > 0
     and not exists (select 1 from jsonb_array_elements(p_photos) e where e ? 'kind')
     and exists (select 1 from public.chat_channels c where c.id = p_channel_id and c.kind <> 'direct') then
    update public.gift_photo_members g set gamble_count = g.gamble_count + 1
      from public.chat_channels c
     where c.id = p_channel_id and g.club_id = c.club_id and g.user_id = (select auth.uid())
       and g.gamble_every is not null
    returning g.* into v_rule;
    if v_rule.user_id is not null and v_rule.gamble_count % v_rule.gamble_every = 0 then
      v_q := v_rule.gamble_question; v_a := v_rule.gamble_option_a; v_b := v_rule.gamble_option_b;
    end if;
  end if;
  perform public.gamble_validate(v_q, v_a, v_b, p_correct);
  if p_photos is null or jsonb_typeof(p_photos) <> 'array' or jsonb_array_length(p_photos) = 0
     or p_photos @> '[{"kind":"audio"}]' then
    raise exception 'Gamble surprises need a photo or video' using errcode = 'P0001';
  end if;
  perform set_config('gg.sending_gamble', 'on', true);
  v_msg := public.send_message(p_channel_id, '', p_client_id, p_photos, '{}'::uuid[], false,
                               p_reply_to, null, false, true);
  perform set_config('gg.sending_gamble', 'off', true);
  insert into public.chat_gambles (message_id, club_id, channel_id, question, option_a, option_b, correct, created_by)
  values (v_msg.id, v_msg.club_id, v_msg.channel_id, btrim(v_q), btrim(v_a), btrim(v_b), p_correct,
          v_msg.sender_id)
  on conflict (message_id) do nothing;
  return v_msg;
end;
$$;

-- Admins: turn any photo (or surprise) into a gamble (they pick the right answer).
create function public.set_message_gamble(
  p_message_id uuid, p_question text, p_option_a text, p_option_b text, p_correct smallint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_msg public.chat_messages;
begin
  select * into v_msg from public.chat_messages where id = p_message_id;
  if v_msg.id is null or not coalesce(public.is_club_admin(v_msg.club_id), false)
     or not coalesce(public.can_see_channel(v_msg.channel_id), false) then
    raise exception 'Only admins can make gamble surprises' using errcode = '42501';
  end if;
  if v_msg.deleted_at is not null or v_msg.view_once or v_msg.photos = '[]'::jsonb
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
  on conflict (message_id) do update
    set question = excluded.question, option_a = excluded.option_a, option_b = excluded.option_b,
        correct = excluded.correct, created_by = excluded.created_by;
  -- Also tells open chats (realtime) to reload it.
  update public.chat_messages set gift = true where id = v_msg.id;
end;
$$;

-- The right answer, for whoever set it (the poster, or the admin who made it a gamble).
create function public.gamble_answer(p_message_id uuid)
returns smallint
language sql
stable
security definer
set search_path = ''
as $$
  select g.correct from public.chat_gambles g
    join public.chat_messages m on m.id = g.message_id
   where g.message_id = p_message_id
     and coalesce(public.can_see_channel(g.channel_id), false)
     and g.created_by = (select auth.uid());
$$;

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
$$;

-- A plain photo send on the rule's turn is refused: the app must ask the sender for the answer
-- and use send_gamble. Other photo sends just move the count along.
create function public.chat_gamble_after_send()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rule public.gift_photo_members;
begin
  if coalesce(current_setting('gg.sending_gamble', true), '') = 'on' then
    return null;
  end if;
  if new.view_once or new.forwarded or new.photos = '[]'::jsonb or new.sender_id is null
     or exists (select 1 from jsonb_array_elements(new.photos) e where e ? 'kind')
     or exists (select 1 from public.chat_channels c where c.id = new.channel_id and c.kind = 'direct') then
    return null;
  end if;
  update public.gift_photo_members g set gamble_count = g.gamble_count + 1
   where g.club_id = new.club_id and g.user_id = new.sender_id and g.gamble_every is not null
  returning * into v_rule;
  if v_rule.user_id is not null and v_rule.gamble_count % v_rule.gamble_every = 0 then
    raise exception 'This photo is a gamble surprise: pick the right answer first' using errcode = 'P7601';
  end if;
  return null;
end;
$$;
create trigger chat_messages_gamble_rule after insert on public.chat_messages
  for each row execute function public.chat_gamble_after_send();

create function public.set_member_gamble_every(
  p_club_id uuid, p_user_id uuid, p_every smallint,
  p_question text default null, p_option_a text default null, p_option_b text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not coalesce(public.is_club_admin(p_club_id), false) then
    raise exception 'Only admins can change this' using errcode = '42501';
  end if;
  if p_every is not null and p_every not between 1 and 5 then
    raise exception 'Pick every 1 to 5 photos' using errcode = 'P0001';
  end if;
  if p_every is not null then
    perform public.gamble_validate(p_question, p_option_a, p_option_b, 1::smallint);
  end if;
  update public.gift_photo_members
     set gamble_every = p_every, gamble_count = 0,
         gamble_question = case when p_every is null then null else btrim(p_question) end,
         gamble_option_a = case when p_every is null then null else btrim(p_option_a) end,
         gamble_option_b = case when p_every is null then null else btrim(p_option_b) end
   where club_id = p_club_id and user_id = p_user_id;
  if not found then
    raise exception 'Turn on "Photos as surprises" first' using errcode = 'P0001';
  end if;
end;
$$;

-- ── Profile: most used emojis ─────────────────────────────────────────────────────────────
-- Top 3 from messages in group chats (not private chats) and all reactions (messages, profile
-- photos, moods). Club emoji count as :name:.
create function public.member_top_emojis(p_club_id uuid, p_user_id uuid)
returns table (emoji text, uses integer)
language sql
stable
security definer
set search_path = ''
as $$
  with used as (
    select (regexp_matches(m.body,
             '(:[a-z0-9_]+:|[\U0001F300-\U0001F3FA\U0001F400-\U0001FAFF\u2600-\u27BF])', 'g'))[1] as e
      from public.chat_messages m
      join public.chat_channels c on c.id = m.channel_id and c.kind <> 'direct'
     where m.club_id = p_club_id and m.sender_id = p_user_id and m.deleted_at is null
       and m.body ~ '[:\U0001F300-\U0001FAFF\u2600-\u27BF]'
    union all
    select r.emoji from public.chat_reactions r where r.club_id = p_club_id and r.user_id = p_user_id
    union all
    select r.emoji from public.profile_photo_reactions r where r.user_id = p_user_id
    union all
    select l.emoji from public.mood_comment_likes l where l.user_id = p_user_id and l.emoji is not null
  )
  select u.e, count(*)::int
    from used u
   where coalesce(public.is_club_member(p_club_id), false)
     and exists (select 1 from public.club_members cm where cm.club_id = p_club_id and cm.user_id = p_user_id)
     and (u.e !~ '^:' or exists (select 1 from public.club_emoji ce
                                  where ce.club_id = p_club_id and ':' || ce.name || ':' = u.e))
   group by u.e
   order by count(*) desc, u.e
   limit 3;
$$;

-- ── Paid edits now cost 2 points ──────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.edit_message(p_message_id uuid, p_body text)
 RETURNS chat_messages
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid   uuid := (select auth.uid());
  v_msg   public.chat_messages;
  v_body  text := btrim(coalesce(p_body, ''));
  v_tz    text;
  v_points int;
begin
  select * into v_msg from public.chat_messages where id = p_message_id for update;
  if v_msg.id is null or v_msg.kind <> 'user' or v_msg.deleted_at is not null
     or not coalesce(public.can_see_channel(v_msg.channel_id), false) then
    raise exception 'Message not found' using errcode = '42501';
  end if;

  if v_msg.sender_id = v_uid then
    if char_length(v_body) = 0 and jsonb_array_length(v_msg.photos) = 0 then
      raise exception 'Message is empty' using errcode = 'P0001';
    end if;
    update public.chat_messages set body = v_body, edited_at = now()
     where id = v_msg.id returning * into v_msg;
    return v_msg;
  end if;

  -- Someone else's message.
  if char_length(v_body) = 0 then
    raise exception 'Message is empty' using errcode = 'P0001';
  end if;
  if char_length(btrim(v_msg.body)) = 0 or v_msg.view_once or v_msg.expires_at is not null
     or v_msg.body ~ '^ggenc1\.' then
    raise exception 'This message can''t be edited' using errcode = 'P0001';
  end if;
  if v_body = btrim(v_msg.body) then
    raise exception 'Nothing changed' using errcode = 'P0001';
  end if;
  if v_msg.created_at < now() - interval '24 hours' then
    raise exception 'You can only edit messages from the last 24 hours' using errcode = 'P0001';
  end if;
  select coalesce(timezone, 'Europe/Vilnius') into v_tz from public.clubs where id = v_msg.club_id;
  -- One a day per person (serialised so two quick taps can't both pass).
  perform pg_advisory_xact_lock(hashtextextended('points-spend:' || v_uid, 0));
  if exists (select 1 from public.points_ledger l
              where l.club_id = v_msg.club_id and l.user_id = v_uid and l.kind = 'edit'
                and (l.created_at at time zone v_tz)::date = (now() at time zone v_tz)::date) then
    raise exception 'You''ve used today''s edit. You get a new one at midnight.' using errcode = 'P0001';
  end if;
  select s.points into v_points from public.club_scores_internal(v_msg.club_id) s where s.user_id = v_uid;
  if coalesce(v_points, 0) < 2 then
    raise exception 'Editing someone''s message costs 2 points. You have %.', coalesce(v_points, 0)
      using errcode = 'P0001';
  end if;

  insert into public.points_ledger (club_id, user_id, kind, delta, points, source, reason, created_by)
  values (v_msg.club_id, v_uid, 'edit', -1, 2, 'auto',
          'Edited someone''s message', v_uid);
  -- Kept quiet: no "edited" mark on the message and no notification; the history row (with the
  -- editor) is what others see, and its policy hides it from the author.
  insert into public.chat_message_edits (message_id, channel_id, club_id, body, edited_at, editor_id)
  values (v_msg.id, v_msg.channel_id, v_msg.club_id, v_msg.body, now(), v_uid);
  perform set_config('gg.others_edit', 'on', true);
  update public.chat_messages set body = v_body where id = v_msg.id returning * into v_msg;
  perform set_config('gg.others_edit', 'off', true);
  return v_msg;
end;
$function$;

CREATE OR REPLACE FUNCTION public.set_message_gift(p_message_id uuid, p_gift boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_msg public.chat_messages;
begin
  select * into v_msg from public.chat_messages where id = p_message_id;
  -- The sender can wrap or unwrap their own photos; admins anyone's.
  if v_msg.id is null or not coalesce(public.can_see_channel(v_msg.channel_id), false)
     or not (v_msg.sender_id = (select auth.uid()) or coalesce(public.is_club_admin(v_msg.club_id), false)) then
    raise exception 'You can only wrap your own photos' using errcode = '42501';
  end if;
  if v_msg.deleted_at is not null or v_msg.view_once or v_msg.photos = '[]'::jsonb
     or v_msg.photos @> '[{"kind":"audio"}]' then
    raise exception 'Only photos and videos can be wrapped' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.chat_gambles g where g.message_id = v_msg.id) then
    raise exception 'Gamble surprises stay wrapped' using errcode = 'P0001';
  end if;
  update public.chat_messages set gift = coalesce(p_gift, false) where id = v_msg.id;
end;
$function$;

-- ── Nicknames now cost 2 points ───────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.set_nickname(p_user_id uuid, p_nickname text)
 RETURNS profiles
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_nick    text := nullif(btrim(coalesce(p_nickname, '')), '');
  v_profile public.profiles;
  v_uid     uuid := (select auth.uid());
  v_club    uuid;
  v_points  integer;
begin
  -- Yourself, or someone in a club where you're an active or paused member.
  if p_user_id is null
     or not (p_user_id = (select auth.uid()) or coalesce(public.shares_club_with(p_user_id), false)) then
    raise exception 'You can only set nicknames of fellow club members' using errcode = '42501';
  end if;
  if char_length(v_nick) > 40 then
    raise exception 'Nicknames can be at most 40 characters' using errcode = 'P0001';
  end if;
  select * into v_profile from public.profiles where id = p_user_id;
  if v_profile.id is null then
    raise exception 'Member not found' using errcode = 'P0001';
  end if;
  if v_profile.nickname is not distinct from v_nick then
    return v_profile;
  end if;
  -- Costs 2 points: the club you share with them (for yourself, your own club).
  select m.club_id into v_club from public.club_members m
   where m.user_id = v_uid and m.status in ('active', 'paused')
     and exists (select 1 from public.club_members o where o.club_id = m.club_id and o.user_id = p_user_id)
   order by m.created_at
   limit 1;
  if v_club is null then
    raise exception 'You can only set nicknames of fellow club members' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('points-spend:' || v_uid, 0));
  select s.points into v_points from public.club_scores_internal(v_club) s where s.user_id = v_uid;
  if coalesce(v_points, 0) < 2 then
    raise exception 'Changing a nickname costs 2 points. You have %.', coalesce(v_points, 0)
      using errcode = 'P0001';
  end if;
  insert into public.points_ledger (club_id, user_id, kind, delta, points, source, reason, created_by)
  values (v_club, v_uid, 'nickname', -1, 2, 'auto',
          case when p_user_id = v_uid then 'Changed your nickname'
               else 'Changed ' || public.member_short_name(p_user_id) || '''s nickname' end, v_uid);
  update public.profiles set nickname = v_nick where id = p_user_id returning * into v_profile;
  if v_profile.id is null then
    raise exception 'Member not found' using errcode = 'P0001';
  end if;
  return v_profile;
end;
$function$;

-- ── Silent "phone connected" check-ins every 2 hours (each can flash briefly on Android) ──
CREATE OR REPLACE FUNCTION public.queue_phone_checkins()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_count integer;
begin
  delete from public.notification_deliveries
   where collapse_key = 'checkin' and created_at < now() - interval '1 hour';
  insert into public.notification_deliveries (club_id, user_id, collapse_key, title, body)
  select distinct on (m.user_id) m.club_id, m.user_id, 'checkin', 'Check-in', ''
    from public.club_members m
    join public.profiles p on p.id = m.user_id
   where m.status = 'active'
     and coalesce((select s.share_phone_presence from public.push_settings s where s.user_id = m.user_id), true)
     and exists (select 1 from public.push_subscriptions ps
                  where ps.user_id = m.user_id and ps.endpoint not like 'https://web.push.apple.com/%')
     and not public.in_quiet_hours(m.user_id)
     and (p.reachable_at is null or p.reachable_at < now() - interval '115 minutes')
     and (p.last_seen_at is null or p.last_seen_at < now() - interval '5 minutes')
     and not exists (select 1 from public.notification_deliveries d
                      where d.user_id = m.user_id and d.collapse_key = 'checkin'
                        and d.status in ('pending', 'sending'))
   order by m.user_id, m.created_at;
  get diagnostics v_count = row_count;
  return v_count;
end;
$function$;
select cron.schedule('ganggang-phone-checkins', '0 */2 * * *', 'select public.queue_phone_checkins()');

revoke all on function public.gamble_validate(text, text, text, smallint) from public, anon, authenticated;
revoke all on function public.chat_gamble_after_send() from public, anon, authenticated;
revoke all on function public.send_gamble(uuid, jsonb, text, text, text, smallint, uuid, uuid) from public, anon;
revoke all on function public.set_message_gamble(uuid, text, text, text, smallint) from public, anon;
revoke all on function public.gamble_answer(uuid) from public, anon;
revoke all on function public.place_gamble_bet(uuid, smallint, integer) from public, anon;
revoke all on function public.set_member_gamble_every(uuid, uuid, smallint, text, text, text) from public, anon;
revoke all on function public.my_gamble_turn(uuid) from public, anon;
revoke all on function public.member_top_emojis(uuid, uuid) from public, anon;
revoke all on function public.edit_message(uuid, text) from public, anon;
revoke all on function public.set_nickname(uuid, text) from public, anon;
revoke all on function public.set_message_gift(uuid, boolean) from public, anon;
revoke all on function public.queue_phone_checkins() from public, anon, authenticated;
grant execute on function public.send_gamble(uuid, jsonb, text, text, text, smallint, uuid, uuid) to authenticated;
grant execute on function public.set_message_gamble(uuid, text, text, text, smallint) to authenticated;
grant execute on function public.gamble_answer(uuid) to authenticated;
grant execute on function public.place_gamble_bet(uuid, smallint, integer) to authenticated;
grant execute on function public.set_member_gamble_every(uuid, uuid, smallint, text, text, text) to authenticated;
grant execute on function public.my_gamble_turn(uuid) to authenticated;
grant execute on function public.member_top_emojis(uuid, uuid) to authenticated;
grant execute on function public.edit_message(uuid, text) to authenticated;
grant execute on function public.set_nickname(uuid, text) to authenticated;
grant execute on function public.set_message_gift(uuid, boolean) to authenticated;
