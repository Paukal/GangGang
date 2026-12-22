-- Authenticated device directory and one-use public prekey transport.
-- Private prekeys are generated and kept by the browser.
create table chat_private.delivery_devices (
  user_id uuid not null references chat_private.keys(user_id) on delete cascade,
  device_id uuid not null,
  last_active timestamptz not null,
  primary key (user_id, device_id)
);

create table chat_private.delivery_packages (
  user_id uuid not null references chat_private.keys(user_id) on delete cascade,
  id uuid not null,
  device_id uuid not null,
  signed text,
  expires_at timestamptz not null,
  -- Keep the ID after claim or expiry. A retry of publication must never
  -- make the same package available twice for the same account identity.
  primary key (user_id, id)
);
create table chat_private.removed_delivery_devices (
  user_id uuid not null references chat_private.keys(user_id) on delete cascade,
  device_id uuid not null,
  expires_at timestamptz not null,
  primary key (user_id, device_id)
);
create index delivery_device_inactivity on chat_private.delivery_devices(last_active);
create index delivery_device_removal_expiry on chat_private.removed_delivery_devices(expires_at);
create index delivery_packages_available on chat_private.delivery_packages(user_id, device_id, expires_at, id)
  where signed is not null;
create index delivery_packages_expiry on chat_private.delivery_packages(expires_at)
  where signed is not null;

alter table chat_private.delivery_devices enable row level security;
alter table chat_private.delivery_packages enable row level security;
alter table chat_private.removed_delivery_devices enable row level security;
revoke all on chat_private.delivery_devices, chat_private.delivery_packages,
  chat_private.removed_delivery_devices from public, anon, authenticated;

create function chat_private.reset_delivery_keys()
returns trigger language plpgsql set search_path = '' as $$
begin
  -- The identity row lock serializes replacement with publication and claims.
  delete from chat_private.delivery_devices where user_id = new.user_id;
  delete from chat_private.delivery_packages where user_id = new.user_id;
  delete from chat_private.removed_delivery_devices where user_id = new.user_id;
  return new;
end;
$$;
create trigger reset_delivery_keys after update of keys on chat_private.keys
  for each row when (old.keys is distinct from new.keys)
  execute function chat_private.reset_delivery_keys();

create function public.chat_device_keys(p_device uuid, p_keys jsonb, p_packages jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_keys jsonb;
  v_remaining integer;
  v_active boolean;
  v_now timestamptz;
begin
  if v_user is null then
    raise exception 'Sign in first' using errcode = '42501';
  end if;
  if p_device is null or jsonb_typeof(p_packages) is distinct from 'array' then
    raise exception 'Invalid chat delivery keys' using errcode = '22023';
  end if;
  if jsonb_array_length(p_packages) > 256 or exists (
    select 1 from jsonb_array_elements(p_packages) as x(package)
    where jsonb_typeof(package) <> 'object'
       or package is distinct from jsonb_build_object('id', package->'id', 'signed', package->'signed')
       or jsonb_typeof(package->'id') is distinct from 'string'
       or jsonb_typeof(package->'signed') is distinct from 'string'
       or package->>'id' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or octet_length(package->>'signed') > 2048
       or package->>'signed' !~ '^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'
  ) then
    raise exception 'Invalid chat delivery keys' using errcode = '22023';
  end if;

  select k.keys into v_keys from chat_private.keys k where k.user_id = v_user for update;
  if not found or p_keys is distinct from v_keys then
    raise exception 'Chat keys changed' using errcode = 'P7502';
  end if;
  v_now := clock_timestamp();
  if exists (
    select 1 from chat_private.removed_delivery_devices
    where user_id = v_user and device_id = p_device and expires_at > v_now
  ) then
    raise exception 'Chat device was removed' using errcode = 'P7506';
  end if;
  select exists (
    select 1 from chat_private.delivery_devices
    where user_id = v_user and device_id = p_device and last_active > v_now - interval '30 days'
  ) into v_active;
  if not v_active and jsonb_array_length(p_packages) = 0 then
    return '{"remaining":0}'::jsonb;
  end if;
  if not v_active and (
    select count(*) from chat_private.delivery_devices
    where user_id = v_user and last_active > v_now - interval '30 days'
  ) >= 8 then
    raise exception 'Too many active chat devices' using errcode = 'P7505';
  end if;

  -- A returning browser republishes fresh packages after inactivity.
  update chat_private.delivery_packages
  set signed = null
  where user_id = v_user and device_id = p_device and signed is not null and (
      expires_at <= v_now or exists (
        select 1 from chat_private.delivery_devices
        where user_id = v_user and device_id = p_device and last_active <= v_now - interval '30 days'
      )
  );
  insert into chat_private.delivery_packages(user_id, id, device_id, signed, expires_at)
  select v_user, (package->>'id')::uuid, p_device, package->>'signed', v_now + interval '45 days'
  from jsonb_array_elements(p_packages) as x(package)
  on conflict (user_id, id) do nothing;
  select count(*) into v_remaining
  from chat_private.delivery_packages
  where user_id = v_user and device_id = p_device and signed is not null and expires_at > v_now;
  if v_remaining > 256 then
    raise exception 'Too many available chat delivery keys' using errcode = 'P7505';
  end if;
  if v_active or v_remaining > 0 then
    insert into chat_private.delivery_devices(user_id, device_id, last_active)
    values(v_user, p_device, v_now)
    on conflict (user_id, device_id) do update set last_active = excluded.last_active;
  end if;
  return jsonb_build_object('remaining', v_remaining);
end;
$$;

create function chat_private.ready_delivery_devices(p_users uuid[], p_now timestamptz)
returns table (user_id uuid, device_id uuid) language sql stable set search_path = '' as $$
  select d.user_id, d.device_id from chat_private.delivery_devices d
  where d.user_id = any(p_users) and d.last_active > p_now - interval '30 days'
    and exists (
      select 1 from chat_private.delivery_packages p
      where p.user_id = d.user_id and p.device_id = d.device_id
        and p.signed is not null and p.expires_at > p_now
    );
$$;

create function public.chat_delivery_status(p_channel_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(member.id, exists (
    select 1 from chat_private.ready_delivery_devices(array[member.id::uuid], statement_timestamp())
  )), '{}'::jsonb)
  from jsonb_each(public.chat_key_roster(p_channel_id)) as member(id, keys)
  where jsonb_typeof(member.keys) = 'object';
$$;

create function public.chat_claim_keys(p_channel_id uuid, p_roster jsonb, p_users uuid[])
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_club uuid;
  v_roster jsonb;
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
  if coalesce(cardinality(p_users), 0) = 0 or array_ndims(p_users) <> 1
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
  return v_result;
end;
$$;

create function public.chat_remove_device(p_device uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'Sign in first' using errcode = '42501';
  end if;
  if p_device is null then
    raise exception 'Invalid chat device' using errcode = '22023';
  end if;
  perform 1 from chat_private.keys where user_id = v_user for update;
  if not found then
    return 'true'::jsonb;
  end if;
  -- Fence delayed publications even if they began before the device's first
  -- registration. A new enrollment uses a new device UUID.
  insert into chat_private.removed_delivery_devices(user_id, device_id, expires_at)
  values(v_user, p_device, clock_timestamp() + interval '45 days')
  on conflict (user_id, device_id) do update set expires_at = excluded.expires_at;
  update chat_private.delivery_packages set signed = null
  where user_id = v_user and device_id = p_device and signed is not null;
  delete from chat_private.delivery_devices where user_id = v_user and device_id = p_device;
  return 'true'::jsonb;
end;
$$;

create function chat_private.cleanup_delivery_keys()
returns void language plpgsql set search_path = '' as $$
declare
  v_now timestamptz := clock_timestamp();
  v_user uuid;
begin
  for v_user in
    select k.user_id from chat_private.keys k where exists (
      select 1 from chat_private.delivery_packages p
      where p.user_id = k.user_id and p.signed is not null and p.expires_at <= v_now
    ) or exists (
      select 1 from chat_private.delivery_devices d
      where d.user_id = k.user_id and d.last_active <= v_now - interval '30 days'
    ) order by k.user_id for update skip locked
  loop
    update chat_private.delivery_packages p set signed = null
    where p.user_id = v_user and p.signed is not null and (p.expires_at <= v_now or exists (
      select 1 from chat_private.delivery_devices d
      where d.user_id = p.user_id and d.device_id = p.device_id
        and d.last_active <= v_now - interval '30 days'
    ));
    delete from chat_private.delivery_devices
    where user_id = v_user and last_active <= v_now - interval '30 days';
  end loop;
  delete from chat_private.removed_delivery_devices where expires_at <= v_now;
end;
$$;

revoke all on function chat_private.reset_delivery_keys(), chat_private.cleanup_delivery_keys(),
  chat_private.ready_delivery_devices(uuid[], timestamptz),
  public.chat_device_keys(uuid, jsonb, jsonb), public.chat_delivery_status(uuid), public.chat_claim_keys(uuid, jsonb, uuid[]),
  public.chat_remove_device(uuid) from public, anon, authenticated;
grant execute on function public.chat_device_keys(uuid, jsonb, jsonb), public.chat_delivery_status(uuid),
  public.chat_claim_keys(uuid, jsonb, uuid[]), public.chat_remove_device(uuid) to authenticated;

select cron.schedule('ganggang-chat-delivery-key-cleanup', '33 3 * * *', 'select chat_private.cleanup_delivery_keys()');
