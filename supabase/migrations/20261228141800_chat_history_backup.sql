-- Optional history recovery. The authenticator's PRF output, the recovery code,
-- the archive private key and the encrypted content keys are opened on-device.
-- Only the signed opt-in (containing a separate public archive key) is shared.
create table chat_private.history_backups (
  user_id uuid primary key references chat_private.keys(user_id) on delete cascade,
  version smallint not null default 1 check (version = 1),
  credential text not null,
  wrapped text not null,
  recovery text not null,
  consent text not null,
  write_hash bytea not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table chat_private.history_entries (
  user_id uuid not null references chat_private.history_backups(user_id) on delete cascade,
  message_id uuid not null references public.chat_messages(id) on delete cascade,
  digest text not null,
  wrapped text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key(user_id, message_id)
);
create index history_entries_message on chat_private.history_entries(message_id);
alter table chat_private.history_backups enable row level security;
alter table chat_private.history_entries enable row level security;
revoke all on chat_private.history_backups, chat_private.history_entries from public, anon, authenticated;
create trigger history_backups_updated_at before update on chat_private.history_backups
  for each row execute function public.set_updated_at();
create trigger history_entries_updated_at before update on chat_private.history_entries
  for each row execute function public.set_updated_at();

-- An identity replacement retires the old passkey and its entire archive.
-- Hard deletion cascades. Soft deletion or a changed envelope removes all
-- copies of the previous version, including a live update or expiring photo.
create function chat_private.forget_history()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'keys' then
    delete from chat_private.history_backups where user_id = old.user_id;
  else
    delete from chat_private.history_entries where message_id = old.id;
  end if;
  return null;
end;
$$;
create trigger forget_identity_history after update of keys on chat_private.keys
  for each row when (new.keys is distinct from old.keys) execute function chat_private.forget_history();
create trigger forget_message_history after update of deleted_at, payload, expires_at, view_once, sealed_live_until
  on public.chat_messages for each row
  when (new.deleted_at is not null or new.expires_at is not null or new.view_once
        or new.sealed_live_until is not null or (new.payload->>'sealed') is distinct from (old.payload->>'sealed'))
  execute function chat_private.forget_history();

create function public.chat_history_enable(
  p_keys jsonb, p_credential text, p_wrapped text, p_consent text, p_recovery text, p_rotation_secret text
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_key chat_private.keys;
  v_jwe constant text := '^[A-Za-z0-9_-]+\.\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$';
begin
  if v_user is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if p_credential is null or octet_length(p_credential) > 1364 or p_credential !~ '^[A-Za-z0-9_-]+$'
     or p_wrapped is null or octet_length(p_wrapped) > 16384 or p_wrapped !~ v_jwe
     or p_recovery is null or octet_length(p_recovery) > 16384 or p_recovery !~ v_jwe
     or p_consent is null or octet_length(p_consent) > 2048
     or p_consent !~ '^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{86}$' then
    raise exception 'Invalid encrypted chat backup' using errcode = '22023';
  end if;
  -- Same proof as identity replacement, only at setup. Subsequent uploads
  -- use a separate domain-specific proof that cannot replace the identity.
  select * into v_key from chat_private.keys where user_id = v_user for update;
  if not found or p_keys is distinct from v_key.keys then
    raise exception 'Chat keys changed' using errcode = 'P7503';
  end if;
  if p_rotation_secret is null or p_rotation_secret !~ '^[A-Za-z0-9_-]{43}$'
     or encode(extensions.digest(p_rotation_secret,'sha256'),'hex') <> v_key.rotation_hash then
    raise exception 'Current chat key proof required' using errcode = '42501';
  end if;
  insert into chat_private.history_backups(user_id, credential, wrapped, consent, recovery, write_hash)
    values (v_user, p_credential, p_wrapped, p_consent, p_recovery, extensions.digest(
      encode(extensions.digest('ganggang-history-write-v1:' || p_rotation_secret,'sha256'),'hex'),'sha256'))
    on conflict do nothing;
  if not found and not exists (
    select 1 from chat_private.history_backups b where b.user_id = v_user
      and b.credential = p_credential and b.wrapped = p_wrapped
      and b.consent = p_consent and b.recovery = p_recovery
  ) then
    raise exception 'A chat history backup already exists' using errcode = 'P7503';
  end if;
end;
$$;

create function public.chat_history_status()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('version', version, 'credential', credential,
                           'wrapped', wrapped, 'recovery', recovery, 'consent', consent)
  from chat_private.history_backups where user_id = (select auth.uid());
$$;

-- Decode only the signed payload. Its SHA-256 digest matches the local
-- message-key index, including on browsers that consumed their delivery key.
create function chat_private.history_payload(p_envelope text)
returns bytea language sql immutable strict set search_path = '' as $$
  select decode(translate(part, '-_', '+/') || repeat('=', (4 - length(part) % 4) % 4), 'base64')
  from (select split_part(p_envelope, '.', 2) as part) encoded;
$$;

-- Index only original recipients without an inline archive box. Reopening
-- chat must not parse every club's messages. These are candidates, never
-- proof of authorization or a substitute for the client's signature checks.
create function chat_private.history_candidates(p_envelope text)
returns uuid[] language plpgsql immutable strict set search_path = '' as $$
declare
  v_content jsonb;
begin
  v_content := convert_from(chat_private.history_payload(p_envelope), 'UTF8')::jsonb;
  return array(
    select distinct (r#>>'{header,user}')::uuid
    from jsonb_array_elements(v_content#>'{boxes,recipients}') r
    where r#>>'{header,user}' ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      and not coalesce(v_content->'history' ? (r#>>'{header,user}'), false)
  );
exception when data_exception or program_limit_exceeded then
  -- Older formats and malformed envelopes must not poison an entire page.
  return '{}';
end;
$$;
create index chat_history_candidates on public.chat_messages
  using gin (chat_private.history_candidates(payload->>'sealed'))
  where kind = 'user' and payload ? 'sealed' and deleted_at is null
    and expires_at is null and not view_once and sealed_live_until is null;

create function chat_private.history_digest(p_envelope text)
returns text language sql immutable strict set search_path = '' as $$
  select translate(encode(extensions.digest(chat_private.history_payload(p_envelope), 'sha256'),
                          'base64'), '+/=', '-_');
$$;

-- Being an administrator of a private group does not make one a recipient.
-- Recheck access and the direct-chat deadline on every page, write and read,
-- even when expiry cleanup has not run yet.
create function chat_private.history_visible(m public.chat_messages, p_user uuid)
returns boolean language sql stable set search_path = '' as $$
  select m.kind = 'user' and m.payload ? 'sealed' and m.deleted_at is null
    and m.expires_at is null and not m.view_once and m.sealed_live_until is null
    and public.can_see_channel(m.channel_id)
    and exists (
      select 1 from public.chat_channels c where c.id = m.channel_id
        and (c.kind <> 'direct' or m.created_at > statement_timestamp() - interval '24 hours')
        and exists (select 1 from chat_private.recipients(c.id) r where r.user_id = p_user)
    );
$$;

create function public.chat_history_missing(p_before uuid default null, p_limit integer default 100)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
begin
  if not exists (select 1 from chat_private.history_backups where user_id = v_user) then
    raise exception 'Enable chat history backup first' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not between 1 and 100 then
    raise exception 'Invalid history page size' using errcode = '22023';
  end if;
  return (
    select coalesce(jsonb_agg(to_jsonb(page) order by page.id desc), '[]'::jsonb)
    from (
      select m.id, m.client_id, m.channel_id, m.sender_id, m.reply_to, m.kind, m.created_at,
             m.deleted_at, m.expires_at, m.view_once, m.sealed_live_until, m.payload,
             chat_private.history_digest(m.payload->>'sealed') as digest
      from public.chat_messages m
      where (p_before is null or m.id < p_before)
        and m.kind = 'user' and m.payload ? 'sealed' and m.deleted_at is null
        and m.expires_at is null and not m.view_once and m.sealed_live_until is null
        and chat_private.history_candidates(m.payload->>'sealed') @> array[v_user]
        and not exists (select 1 from chat_private.history_entries e
                        where e.user_id = v_user and e.message_id = m.id)
        and chat_private.history_visible(m, v_user)
      order by m.id desc limit p_limit
    ) page
  );
end;
$$;

create function public.chat_history_put(p_items jsonb, p_keys jsonb, p_proof text)
returns text[] language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_msg public.chat_messages;
  v_item record;
  v_accepted text[] := '{}';
begin
  if jsonb_typeof(p_items) is distinct from 'array' or octet_length(p_items::text) > 1048576 then
    raise exception 'Invalid history batch' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) > 200 or exists (
    select 1 from jsonb_array_elements(p_items) x
    where x is distinct from jsonb_build_object('id',x->'id','digest',x->'digest','wrapped',x->'wrapped')
       or jsonb_typeof(x->'id') is distinct from 'string'
       or x->>'id' !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
       or jsonb_typeof(x->'digest') is distinct from 'string'
       or x->>'digest' !~ '^[A-Za-z0-9_-]{43}$'
       or jsonb_typeof(x->'wrapped') is distinct from 'string'
       or octet_length(x->>'wrapped') > 4096
       or x->>'wrapped' !~ '^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$'
  ) then
    raise exception 'Invalid encrypted history entry' using errcode = '22023';
  end if;
  perform 1 from chat_private.keys k join chat_private.history_backups b using(user_id)
    where k.user_id = v_user and k.keys = p_keys and p_proof ~ '^[0-9a-f]{64}$'
      and b.write_hash = extensions.digest(p_proof,'sha256') for share of k;
  if not found then raise exception 'History backup proof required' using errcode = '42501'; end if;
  for v_item in select * from jsonb_to_recordset(p_items) as x(id uuid,digest text,wrapped text) order by id
  loop
    -- Lock before checking the digest. A simultaneous edit or delete either
    -- wins and is skipped here, or subsequently clears the archive entry.
    select m.* into v_msg from public.chat_messages m
      where m.id = v_item.id and chat_private.history_visible(m, v_user)
        and chat_private.history_candidates(m.payload->>'sealed') @> array[v_user] for share;
    if not found or chat_private.history_digest(v_msg.payload->>'sealed') is distinct from v_item.digest then
      continue;
    end if;
    insert into chat_private.history_entries(user_id,message_id,digest,wrapped)
      values (v_user,v_item.id,v_item.digest,v_item.wrapped) on conflict do nothing;
    -- Multiple devices can encrypt the same key with different randomness.
    -- A retry or competing upload must never overwrite the first accepted key.
    v_accepted := array_append(v_accepted,v_item.digest);
  end loop;
  return v_accepted;
end;
$$;

create function public.chat_history_get(p_message_id uuid, p_digest text)
returns text language sql stable security definer set search_path = '' as $$
  select e.wrapped from chat_private.history_entries e
    join public.chat_messages m on m.id = e.message_id
  where e.user_id = (select auth.uid()) and e.message_id = p_message_id and e.digest = p_digest
    and chat_private.history_visible(m, e.user_id);
$$;

-- Preserve the existing one-use claim checks, rate limits and exact retry
-- snapshot. Consent never substitutes for an active device or a delivery key.
create or replace function public.chat_claim_keys(p_channel_id uuid, p_roster jsonb, p_users uuid[],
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
    ) || coalesce((select jsonb_build_object('consent',b.consent)
      from chat_private.history_backups b where b.user_id = v_package.user_id), '{}'::jsonb));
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

revoke all on function chat_private.forget_history(), chat_private.history_payload(text),
  chat_private.history_candidates(text), chat_private.history_digest(text),
  chat_private.history_visible(public.chat_messages,uuid) from public, anon, authenticated;
revoke all on function public.chat_history_enable(jsonb,text,text,text,text,text),
  public.chat_history_status(), public.chat_history_missing(uuid,integer),
  public.chat_history_put(jsonb,jsonb,text), public.chat_history_get(uuid,text),
  public.chat_claim_keys(uuid,jsonb,uuid[],uuid,uuid) from public, anon, authenticated;
grant execute on function public.chat_history_enable(jsonb,text,text,text,text,text),
  public.chat_history_status(), public.chat_history_missing(uuid,integer),
  public.chat_history_put(jsonb,jsonb,text), public.chat_history_get(uuid,text),
  public.chat_claim_keys(uuid,jsonb,uuid[],uuid,uuid) to authenticated;
