-- Private call signals are authored by the database and delivered to the
-- recipient's own topic. Realtime caches topic access, so the relay also
-- checks current admission on every delivery.
create or replace function public.start_call(p_channel_id uuid, p_video boolean default false)
returns public.calls
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_chan public.chat_channels;
  v_call public.calls;
  v_name text;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  select * into v_chan from public.chat_channels where id = p_channel_id;
  if v_chan.id is null or not coalesce(public.can_see_channel(v_chan.id), false) then
    raise exception 'Chat not found' using errcode = 'P0002';
  end if;
  if not exists (select 1 from chat_private.recipients(p_channel_id) where user_id = v_uid) then
    raise exception 'Chat not found' using errcode = 'P0002';
  end if;
  if v_chan.is_archived then
    raise exception 'This chat is archived' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.club_members m
                 where m.club_id = v_chan.club_id and m.user_id = v_uid and m.status = 'active') then
    raise exception 'Only active members can call' using errcode = '42501';
  end if;

  -- Drop silent calls first so a crashed call doesn't block a new one.
  perform public.settle_call(c.id) from public.calls c
  where c.channel_id = p_channel_id and c.ended_at is null;
  select * into v_call from public.calls where channel_id = p_channel_id and ended_at is null;
  if v_call.id is not null then
    return v_call;
  end if;

  insert into public.calls (club_id, channel_id, started_by, video)
  values (v_chan.club_id, p_channel_id, v_uid, coalesce(p_video, false))
  returning * into v_call;
  insert into public.call_participants (call_id, user_id, club_id)
  values (v_call.id, v_uid, v_call.club_id);

  v_name := coalesce(public.member_short_name(v_uid), 'A member');
  perform public.enqueue_notifications(
    v_call.club_id,
    array(select u from unnest(public.channel_audience(p_channel_id)) as u where u <> v_uid),
    'call',
    case when v_chan.kind = 'direct' then '📞 ' || v_name || ' is calling'
         else '📞 ' || v_name || ' started a call in ' || v_chan.name end,
    case when v_call.video then 'Video call · tap to answer' else 'Voice call · tap to answer' end,
    '/chat/' || v_chan.slug || '?call=' || v_call.id,
    'call:' || v_call.id);
  return v_call;
end;
$$;

create or replace function public.join_call(p_call_id uuid)
returns public.calls
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_call public.calls;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  select * into v_call from public.calls where id = p_call_id for update;
  if v_call.id is null or not coalesce(public.can_see_channel(v_call.channel_id), false) then
    raise exception 'Call not found' using errcode = 'P0002';
  end if;
  if not exists (select 1 from chat_private.recipients(v_call.channel_id) where user_id = v_uid) then
    raise exception 'Call not found' using errcode = 'P0002';
  end if;
  if v_call.ended_at is not null then
    raise exception 'This call has ended' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.club_members m
                 where m.club_id = v_call.club_id and m.user_id = v_uid and m.status = 'active') then
    raise exception 'Only active members can call' using errcode = '42501';
  end if;
  if (select count(*) from public.call_participants
      where call_id = p_call_id and left_at is null and user_id <> v_uid) >= 8 then
    raise exception 'This call is full (8 people)' using errcode = 'P0001';
  end if;

  insert into public.call_participants (call_id, user_id, club_id)
  values (p_call_id, v_uid, v_call.club_id)
  on conflict (call_id, user_id) do update
    set left_at = null, declined = false, heartbeat_at = now(), joined_at = now();
  if v_uid is distinct from v_call.started_by and v_call.answered_at is null then
    update public.calls set answered_at = now() where id = p_call_id returning * into v_call;
  end if;
  return v_call;
end;
$$;

create function chat_private.call_signal_members(p_call_id uuid)
returns table (user_id uuid)
language sql stable set search_path = ''
as $$
  select p.user_id
  from public.calls c
  join public.call_participants p on p.call_id = c.id and p.left_at is null
  join public.club_members m on m.club_id = c.club_id and m.user_id = p.user_id
                            and m.status = 'active'
  join chat_private.recipients(c.channel_id) r on r.user_id = p.user_id
  where c.id = p_call_id and c.ended_at is null;
$$;

create or replace function public.can_use_call_topic(p_topic text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from public.call_participants p
    where p.user_id = (select auth.uid()) and p.left_at is null
      and p_topic = 'call-signal:' || p.call_id::text || ':' || p.user_id::text
      and p.user_id in (select user_id from chat_private.call_signal_members(p.call_id))
  );
$$;

drop policy "calls: chat members send" on realtime.messages;
drop policy "calls: chat members receive" on realtime.messages;
create policy "calls: admitted participants receive their signals" on realtime.messages
  for select to authenticated
  using (extension = 'broadcast' and public.can_use_call_topic((select realtime.topic())));

-- Keep this boundary if another feature later adds a broader broadcast policy.
create policy "calls: only the server sends call signals" on realtime.messages
  as restrictive for insert to anon, authenticated
  with check (coalesce((select realtime.topic()), '') not like 'call-signal:%'
              and coalesce(topic, '') not like 'call-signal:%');

create function public.send_call_signal(p_call_id uuid, p_signal jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_type text := p_signal->>'type';
  v_to text := p_signal->>'to';
  v_payload jsonb;
  v_recipient uuid;
  v_targets uuid[];
  v_members uuid[];
begin
  select array_agg(user_id) into v_members from chat_private.call_signal_members(p_call_id);
  if not coalesce(v_user = any(v_members), false) then
    raise exception 'You are not in this call' using errcode = '42501';
  end if;
  if jsonb_typeof(p_signal) is distinct from 'object' or pg_column_size(p_signal) > 65536
     or p_signal ? 'from' then
    raise exception 'Invalid call signal' using errcode = '22023';
  end if;

  v_payload := jsonb_build_object('type', v_type, 'from', v_user);
  case v_type
    when 'join', 'bye' then
      null;
    when 'offer', 'answer' then
      if jsonb_typeof(p_signal->'sdp') is distinct from 'string'
         or length(p_signal->>'sdp') not between 1 and 60000 then
        raise exception 'Invalid call description' using errcode = '22023';
      end if;
      v_payload := v_payload || jsonb_build_object('sdp', p_signal->'sdp');
    when 'ice' then
      if jsonb_typeof(p_signal->'candidate') is distinct from 'object'
         or jsonb_typeof(p_signal->'candidate'->'candidate') is distinct from 'string'
         or length(p_signal->>'candidate') > 2048 then
        raise exception 'Invalid call candidate' using errcode = '22023';
      end if;
      v_payload := v_payload || jsonb_build_object('candidate', p_signal->'candidate');
    when 'media' then
      if jsonb_typeof(p_signal->'mic') is distinct from 'boolean'
         or jsonb_typeof(p_signal->'cam') is distinct from 'boolean' then
        raise exception 'Invalid call media state' using errcode = '22023';
      end if;
      v_payload := v_payload || jsonb_build_object('mic', p_signal->'mic', 'cam', p_signal->'cam');
    when 'react' then
      if jsonb_typeof(p_signal->'emoji') is distinct from 'string'
         or length(p_signal->>'emoji') not between 1 and 40 then
        raise exception 'Invalid call reaction' using errcode = '22023';
      end if;
      v_payload := v_payload || jsonb_build_object('emoji', p_signal->'emoji');
    else
      raise exception 'Unknown call signal' using errcode = '22023';
  end case;

  if v_type in ('offer', 'answer', 'ice') then
    select array_agg(user_id) into v_targets
      from unnest(v_members) as members(user_id)
      where user_id <> v_user and user_id::text = v_to;
    if v_targets is null then
      raise exception 'Recipient is not in this call' using errcode = '42501';
    end if;
    v_payload := v_payload || jsonb_build_object('to', v_to);
  else
    select array_agg(user_id) into v_targets
      from unnest(v_members) as members(user_id) where user_id <> v_user;
  end if;

  foreach v_recipient in array coalesce(v_targets, array[]::uuid[]) loop
    perform realtime.send(v_payload, 'signal', 'call-signal:' || p_call_id || ':' || v_recipient, true);
  end loop;
end;
$$;

create or replace function public.call_heartbeat(p_call_id uuid)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
begin
  if not exists (
    select 1 from chat_private.call_signal_members(p_call_id) where user_id = v_user
  ) then
    return false;
  end if;
  -- Match join_call / settle_call lock ordering.
  perform 1 from public.calls where id = p_call_id for update;
  if not exists (
    select 1 from chat_private.call_signal_members(p_call_id) where user_id = v_user
  ) then
    return false;
  end if;
  update public.call_participants p set left_at = now()
  where p.call_id = p_call_id and p.left_at is null
    and not exists (select 1 from chat_private.call_signal_members(p_call_id) where user_id = p.user_id);
  update public.call_participants set heartbeat_at = now()
  where call_id = p_call_id and user_id = v_user and left_at is null;
  if not found then return false; end if;
  perform public.settle_call(p_call_id);
  return exists (select 1 from public.calls where id = p_call_id and ended_at is null);
end;
$$;

revoke all on function chat_private.call_signal_members(uuid) from public, anon, authenticated;
revoke all on function public.send_call_signal(uuid, jsonb) from public, anon;
grant execute on function public.send_call_signal(uuid, jsonb) to authenticated;

-- The raw database broadcast function is for trusted database callers.
do $$
begin
  -- Some local bootstrap paths install the platform helper when Realtime starts.
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null then
    execute 'revoke execute on function realtime.send(jsonb, text, text, boolean) from public, anon, authenticated';
  end if;
end;
$$;

-- Always lock the call before its participants, as join and heartbeat do.
create or replace function public.leave_call(p_call_id uuid, p_decline boolean default false)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_call public.calls;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  select * into v_call from public.calls where id = p_call_id for update;
  if v_call.id is null or not coalesce(public.can_see_channel(v_call.channel_id), false) then
    raise exception 'Call not found' using errcode = 'P0002';
  end if;
  if v_call.ended_at is not null then
    return;
  end if;
  if coalesce(p_decline, false) then
    insert into public.call_participants (call_id, user_id, club_id, left_at, declined)
    values (p_call_id, v_uid, v_call.club_id, now(), true)
    on conflict (call_id, user_id) do update set left_at = now(), declined = true;
  else
    update public.call_participants set left_at = now()
    where call_id = p_call_id and user_id = v_uid and left_at is null;
  end if;
  perform public.settle_call(p_call_id);
end;
$$;

create or replace function public.sweep_calls()
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
begin
  for v_id in
    select id from public.calls where ended_at is null order by id for update skip locked
  loop
    update public.call_participants set left_at = heartbeat_at
    where call_id = v_id and left_at is null and heartbeat_at < now() - interval '60 seconds';
    perform public.settle_call(v_id);
  end loop;
end;
$$;
