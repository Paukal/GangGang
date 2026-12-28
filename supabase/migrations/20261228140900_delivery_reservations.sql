-- A package is spent as soon as it is disclosed. A reservation only caches
-- that same response for a short transport retry. It never replenishes a pool.
create table chat_private.delivery_claims (
  sender_id uuid not null references auth.users(id) on delete cascade,
  request_id uuid not null,
  client_id uuid not null,
  channel_id uuid not null,
  recipients uuid[] not null,
  roster_hash bytea not null,
  response jsonb,
  created_at timestamptz not null,
  schedule_id uuid,
  accepted_at timestamptz,
  primary key (sender_id, request_id)
);
alter table chat_private.delivery_claims enable row level security;
revoke all on chat_private.delivery_claims from public, anon, authenticated;
create index delivery_claims_outstanding on chat_private.delivery_claims(sender_id, created_at)
  where accepted_at is null;
create index delivery_claims_expiry on chat_private.delivery_claims(created_at);
create index delivery_claims_retry on chat_private.delivery_claims(created_at) where response is not null;

-- Retire the unmetered entry point in the same migration.
drop function public.chat_claim_keys(uuid, jsonb, uuid[]);
create function public.chat_claim_keys(p_channel_id uuid, p_roster jsonb, p_users uuid[],
  p_request_id uuid, p_client_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_club uuid;
  v_roster jsonb;
  v_hash bytea;
  v_users uuid[];
  v_previous chat_private.delivery_claims%rowtype;
  v_now timestamptz;
  v_device record;
  v_package chat_private.delivery_packages%rowtype;
  v_result jsonb := '[]'::jsonb;
  v_claimed_users uuid[] := '{}';
begin
  if v_user is null or not exists (
    select 1 from chat_private.recipients(p_channel_id) where user_id = v_user
  ) then
    raise exception 'Channel not found' using errcode = '42501';
  end if;
  if p_request_id is null or p_client_id is null
     or coalesce(cardinality(p_users), 0) = 0 or array_ndims(p_users) <> 1
     or array_position(p_users, null) is not null
     or not v_user = any(p_users)
     or (select count(distinct u) from unnest(p_users) u) <> cardinality(p_users) then
    raise exception 'Invalid chat delivery audience' using errcode = '22023';
  end if;

  -- Lock in the same order as sealed chat sends. Identity row locks serialize
  -- claims, publications, removals and rotation across overlapping chats.
  select club_id into v_club from public.chat_channels where id = p_channel_id for no key update;
  perform 1 from public.club_members where club_id = v_club order by user_id for share;
  perform 1 from chat_private.keys k join chat_private.recipients(p_channel_id) r using(user_id)
    order by k.user_id for update of k;
  v_roster := public.chat_key_roster(p_channel_id);
  if p_roster is distinct from v_roster or exists (
    select 1 from unnest(p_users) u where jsonb_typeof(v_roster->u::text) is distinct from 'object'
  ) then
    raise exception 'Chat members or keys changed' using errcode = 'P7502';
  end if;

  v_now := clock_timestamp();
  v_users := array(select u from unnest(p_users) u order by u);
  v_hash := extensions.digest(v_roster::text, 'sha256');
  select * into v_previous from chat_private.delivery_claims
    where sender_id = v_user and request_id = p_request_id for update;
  if found then
    -- A lost HTTP response may be retried even when it took the last package.
    -- Do not replay a response across accounts, messages or device retirement.
    if v_previous.channel_id <> p_channel_id or v_previous.client_id <> p_client_id
       or v_previous.recipients <> v_users or v_previous.roster_hash <> v_hash
       or v_previous.response is null or v_previous.created_at <= v_now - interval '5 minutes'
       or exists (
         select 1 from jsonb_array_elements(v_previous.response) item
         where not exists (
           select 1 from chat_private.delivery_packages p
             join chat_private.delivery_devices d using(user_id, device_id)
           where p.user_id = (item->>'user')::uuid and p.device_id = (item->>'device')::uuid
             and p.id = (item->>'id')::uuid and p.expires_at > v_now
             and d.last_active > v_now - interval '30 days'
         )
       ) then
      raise exception 'Delivery request changed or expired' using errcode = 'P7502';
    end if;
    return v_previous.response;
  end if;

  -- Sender identity locks above serialize the check and insert across rooms.
  -- Count only unfinished work. A pending schedule has its own 20-message
  -- limit. Cancelling, replacing or failing it counts it as abandoned again.
  if exists (
    with unfinished as materialized (
      select c.created_at, c.recipients from chat_private.delivery_claims c
      where c.sender_id = v_user and c.accepted_at is null
        and c.created_at > v_now - interval '30 days'
        and not exists (select 1 from public.chat_scheduled_messages s
                        where s.id = c.schedule_id and s.status = 'pending')
    )
    select 1 from unfinished where created_at > v_now - interval '1 day' having count(*) >= 16
    union all
    select 1 from unfinished f cross join lateral unnest(f.recipients) u
      where u <> v_user and u = any(v_users)
      group by u having count(*) >= 24
        or count(*) filter (where f.created_at > v_now - interval '1 day') >= 8
  ) then
    raise exception 'Too many unfinished chat sends' using errcode = 'P7507';
  end if;

  for v_device in
    select user_id, device_id from chat_private.ready_delivery_devices(p_users, v_now)
    order by user_id, device_id
  loop
    select * into v_package from chat_private.delivery_packages
    where user_id = v_device.user_id and device_id = v_device.device_id
      and signed is not null and expires_at > v_now
    order by expires_at, id limit 1 for update;
    if not found then
      raise exception 'A recipient needs more chat delivery keys' using errcode = 'P7505';
    end if;
    update chat_private.delivery_packages set signed = null
    where user_id = v_package.user_id and id = v_package.id;
    v_result := v_result || jsonb_build_array(jsonb_build_object(
      'user', v_package.user_id, 'device', v_package.device_id, 'id', v_package.id, 'signed', v_package.signed
    ));
    if not v_package.user_id = any(v_claimed_users) then
      v_claimed_users := array_append(v_claimed_users, v_package.user_id);
    end if;
  end loop;
  -- Park exhausted browsers. Every requested account still needs at least one
  -- package. Raise to roll back any packages already claimed for other accounts.
  if cardinality(v_claimed_users) <> cardinality(p_users) then
    raise exception 'A recipient needs more chat delivery keys' using errcode = 'P7505';
  end if;
  insert into chat_private.delivery_claims
    (sender_id, request_id, client_id, channel_id, recipients, roster_hash, response, created_at)
    values (v_user, p_request_id, p_client_id, p_channel_id, v_users, v_hash, v_result, v_now);
  return v_result;
end;
$$;

-- Only an actual accepted write settles an allocation. The signed envelope's
-- request ID is a correlation label, never proof of delivery or authority.
-- Read only the bounded outer header. Legacy messages have no such label.
create function chat_private.record_delivery_write()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_header text;
  v_sender uuid;
  v_client uuid;
  v_request uuid;
  v_schedule uuid;
begin
  if tg_table_name = 'chat_scheduled_messages' then
    v_header := split_part(new.sealed_envelope, '.', 1);
    v_sender := new.user_id;
    v_client := new.sealed_client_id;
    v_schedule := new.id;
  else
    v_header := split_part(new.payload->>'sealed', '.', 1);
    v_sender := new.sender_id;
    v_client := new.client_id;
  end if;
  if v_header is null or length(v_header) > 512 then return new; end if;
  begin
    v_request := (convert_from(decode(translate(v_header, '-_', '+/') ||
        repeat('=', (4 - length(v_header) % 4) % 4), 'base64'), 'UTF8')::jsonb->>'request_id')::uuid;
  exception when data_exception then
    return new;
  end;
  if v_request is null then return new; end if;
  update chat_private.delivery_claims
    set response = null, schedule_id = v_schedule,
        accepted_at = case when v_schedule is null then clock_timestamp() end,
        recipients = case when v_schedule is null then '{}'::uuid[] else recipients end
    where sender_id = v_sender and request_id = v_request and channel_id = new.channel_id
      and client_id = v_client and accepted_at is null
      and (v_schedule is null or schedule_id is null);
  return new;
end;
$$;
create trigger record_delivery_send after insert or update of payload on public.chat_messages
  for each row when (new.kind = 'user' and new.payload ? 'sealed')
  execute function chat_private.record_delivery_write();
create trigger record_delivery_schedule after insert on public.chat_scheduled_messages
  for each row when (new.sealed_envelope is not null)
  execute function chat_private.record_delivery_write();

create function chat_private.cleanup_delivery_claims()
returns void language sql set search_path = '' as $$
  update chat_private.delivery_claims set response = null
    where response is not null and created_at <= now() - interval '5 minutes';
  delete from chat_private.delivery_claims where created_at <= now() - interval '30 days';
$$;
revoke all on function chat_private.record_delivery_write(), chat_private.cleanup_delivery_claims(),
  public.chat_claim_keys(uuid, jsonb, uuid[], uuid, uuid) from public, anon, authenticated;
grant execute on function public.chat_claim_keys(uuid, jsonb, uuid[], uuid, uuid) to authenticated;
select cron.schedule('ganggang-chat-claim-cleanup', '*/5 * * * *', 'select chat_private.cleanup_delivery_claims()');
