-- Tie hang-up to a specific admission. The browser may rejoin while a
-- previous HTTP request is still in flight, even after its timeout.
alter table public.call_participants add column admission_id uuid;

alter function public.join_call(uuid) set schema chat_private;
revoke all on function chat_private.join_call(uuid) from public, anon, authenticated;

create function public.join_call(p_call_id uuid, p_admission_id uuid default null)
returns public.calls
language plpgsql security definer set search_path = ''
as $$
declare
  v_call public.calls;
begin
  -- The existing admission acquires the call lock and checks membership and capacity.
  v_call := chat_private.join_call(p_call_id);
  update public.call_participants set admission_id = p_admission_id
  where call_id = p_call_id and user_id = (select auth.uid());
  return v_call;
end;
$$;

alter function public.start_call(uuid, boolean) set schema chat_private;
revoke all on function chat_private.start_call(uuid, boolean) from public, anon, authenticated;

create function public.start_call(
  p_channel_id uuid,
  p_video boolean default false,
  p_admission_id uuid default null
)
returns public.calls
language plpgsql security definer set search_path = ''
as $$
declare
  v_call public.calls;
begin
  v_call := chat_private.start_call(p_channel_id, p_video);
  if p_admission_id is not null then
    -- Start can return an ongoing call. Join it in the same transaction so
    -- both paths give the browser a single admission to release.
    return public.join_call(v_call.id, p_admission_id);
  end if;
  return v_call;
end;
$$;

alter function public.send_call_signal(uuid, jsonb) set schema chat_private;
revoke all on function chat_private.send_call_signal(uuid, jsonb) from public, anon, authenticated;

create function public.send_call_signal(p_call_id uuid, p_signal jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  -- Older clients send bye separately. A queued one must not disconnect
  -- peers after a newer client takes over this account's admission.
  if p_signal->>'type' = 'bye' then
    perform 1 from public.calls where id = p_call_id for update;
    if exists (
      select 1 from public.call_participants
      where call_id = p_call_id and user_id = (select auth.uid())
        and left_at is null and admission_id is not null
    ) then
      return;
    end if;
  end if;
  perform chat_private.send_call_signal(p_call_id, p_signal);
end;
$$;

drop function public.leave_call(uuid, boolean);
create function public.leave_call(
  p_call_id uuid,
  p_decline boolean default false,
  p_admission_id uuid default null,
  p_notify_peers boolean default false
)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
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

  if p_admission_id is null and coalesce(p_decline, false) then
    insert into public.call_participants (call_id, user_id, club_id, left_at, declined)
    values (p_call_id, v_uid, v_call.club_id, now(), true)
    on conflict (call_id, user_id) do update set left_at = now(), declined = true
    where call_participants.left_at is not null or call_participants.admission_id is null;
  else
    -- Null IDs keep the legacy RPC working for legacy calls while protecting
    -- new admissions from a delayed tokenless departure during an upgrade.
    if not exists (
      select 1 from public.call_participants
      where call_id = p_call_id and user_id = v_uid and left_at is null
        and admission_id is not distinct from p_admission_id
    ) then
      return;
    end if;
    if p_admission_id is not null and p_notify_peers then
      begin
        perform chat_private.send_call_signal(p_call_id, '{"type":"bye"}');
      exception when others then
        -- Realtime errors must still allow the participant to leave.
        raise warning 'Could not notify call peers: %', sqlerrm;
      end;
    end if;
    update public.call_participants set left_at = now()
    where call_id = p_call_id and user_id = v_uid and left_at is null;
  end if;
  if found then
    perform public.settle_call(p_call_id);
  end if;
end;
$$;

revoke all on function public.join_call(uuid, uuid) from public, anon;
revoke all on function public.start_call(uuid, boolean, uuid) from public, anon;
revoke all on function public.send_call_signal(uuid, jsonb) from public, anon;
revoke all on function public.leave_call(uuid, boolean, uuid, boolean) from public, anon;
grant execute on function public.join_call(uuid, uuid) to authenticated;
grant execute on function public.start_call(uuid, boolean, uuid) to authenticated;
grant execute on function public.send_call_signal(uuid, jsonb) to authenticated;
grant execute on function public.leave_call(uuid, boolean, uuid, boolean) to authenticated;
