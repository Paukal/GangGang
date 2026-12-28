-- Older clients resume every future live_until and upload raw GPS. Keep
-- encrypted shares completely invisible to that legacy resume query.
alter table public.chat_messages add column sealed_live_until timestamptz;
grant select (sealed_live_until) on public.chat_messages to authenticated;
create index chat_messages_sealed_live_idx on public.chat_messages(sender_id, sealed_live_until)
  where sealed_live_until is not null;
create or replace function public.stop_live_location(p_message_id uuid)
returns public.chat_messages language plpgsql security definer set search_path = '' as $$
declare
  v_msg public.chat_messages;
begin
  update public.chat_messages
     set live_until = case when live_until is not null then least(live_until, now()) end,
         sealed_live_until = case when sealed_live_until is not null then least(sealed_live_until, now()) end
   where id = p_message_id and sender_id = auth.uid()
     and (live_until is not null or sealed_live_until is not null)
   returning * into v_msg;
  if not found then raise exception 'Live location not found' using errcode = 'P0001'; end if;
  return v_msg;
end;
$$;
revoke all on function public.stop_live_location(uuid) from public, anon;
grant execute on function public.stop_live_location(uuid) to authenticated;
alter table public.chat_message_edits add column sealed_envelope text;

-- The database sees public keys, an opaque per-account backup, routing metadata and
-- ciphertext. Only clients can verify signatures, decrypt or check JWE contents.
create schema chat_private;
revoke all on schema chat_private from public, anon, authenticated;

-- Serialize starts across old and new clients before either path updates rows.
-- A retry returning an already ended location must not stop a newer share.
alter function public.send_location(uuid, double precision, double precision, double precision, int, uuid, boolean) set schema chat_private;
revoke all on function chat_private.send_location(uuid, double precision, double precision, double precision, int, uuid, boolean) from public, anon, authenticated;
create function public.send_location(
  p_channel_id uuid, p_lat double precision, p_lng double precision,
  p_accuracy double precision default null, p_live_minutes int default null,
  p_client_id uuid default null, p_forwarded boolean default false
) returns public.chat_messages language plpgsql security definer set search_path = '' as $$
declare
  v_msg public.chat_messages;
begin
  if p_live_minutes is not null then
    perform pg_advisory_xact_lock(hashtextextended('live:' || auth.uid(), 0));
  end if;
  v_msg := chat_private.send_location(p_channel_id, p_lat, p_lng, p_accuracy, p_live_minutes, p_client_id, p_forwarded);
  if p_live_minutes is not null and v_msg.live_until > clock_timestamp() then
    update public.chat_messages set sealed_live_until = clock_timestamp()
      where sender_id = auth.uid() and sealed_live_until > clock_timestamp();
  end if;
  return v_msg;
end;
$$;
revoke all on function public.send_location(uuid, double precision, double precision, double precision, int, uuid, boolean) from public, anon;
grant execute on function public.send_location(uuid, double precision, double precision, double precision, int, uuid, boolean) to authenticated;

create table chat_private.keys (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  keys jsonb not null,
  backup text not null,
  rotation_hash text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger keys_updated_at before update on chat_private.keys
  for each row execute function public.set_updated_at();
alter table chat_private.keys enable row level security;
-- Definer RPCs only. Backups must never be readable through the roster or Realtime.
revoke all on chat_private.keys from public, anon, authenticated;

-- A hard delete removes the message row used to identify retries. Retain only
-- the original submission IDs and acceptance time beyond the retry window.
create table chat_private.accepted_sealed_sends (
  channel_id uuid not null references public.chat_channels(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  client_id uuid not null,
  accepted_at timestamptz not null default clock_timestamp(),
  primary key (channel_id, sender_id, client_id)
);
create index accepted_sealed_sends_accepted_at on chat_private.accepted_sealed_sends (accepted_at);
alter table chat_private.accepted_sealed_sends enable row level security;
revoke all on chat_private.accepted_sealed_sends from public, anon, authenticated;

create function chat_private.public_key(p_key jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(
    p_key = jsonb_build_object('kty', 'EC', 'crv', 'P-256', 'x', p_key->>'x', 'y', p_key->>'y')
    and p_key->>'x' ~ '^[A-Za-z0-9_-]{43}$'
    and p_key->>'y' ~ '^[A-Za-z0-9_-]{43}$', false);
$$;

create function public.chat_key_set(
  p_keys jsonb, p_backup text, p_rotation_hash text,
  p_expected jsonb default null, p_rotation_secret text default null
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_old_hash text;
begin
  if v_uid is null then
    raise exception 'Sign in first' using errcode = '42501';
  end if;
  if p_keys is distinct from jsonb_build_object('enc', p_keys->'enc', 'sig', p_keys->'sig')
     or not chat_private.public_key(p_keys->'enc') or not chat_private.public_key(p_keys->'sig')
     or p_rotation_hash is null or p_rotation_hash !~ '^[a-f0-9]{64}$'
     or p_backup is null or octet_length(p_backup) > 65536
     or p_backup !~ '^[A-Za-z0-9_-]+\.\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$' then
    raise exception 'Invalid public keys or encrypted backup' using errcode = '22023';
  end if;

  -- The verifier is private. Compare and replace both the key and its verifier
  -- in the same statement so an old secret cannot authorize another change.
  if p_expected is null then
    if p_rotation_secret is not null then
      raise exception 'Unexpected key replacement proof' using errcode = '22023';
    end if;
    insert into chat_private.keys (user_id, keys, backup, rotation_hash)
    values (v_uid, p_keys, p_backup, p_rotation_hash)
      on conflict (user_id) do nothing;
  else
    if not exists (select 1 from chat_private.keys where user_id = v_uid and keys = p_expected) then
      raise exception 'Chat keys changed' using errcode = 'P7503';
    end if;
    if p_rotation_secret is null or p_rotation_secret !~ '^[A-Za-z0-9_-]{43}$' then
      raise exception 'Current chat key proof required' using errcode = '42501';
    end if;
    v_old_hash := encode(extensions.digest(p_rotation_secret, 'sha256'), 'hex');
    if p_rotation_hash = v_old_hash or p_keys = p_expected then
      raise exception 'Key replacement requires a new key and verifier' using errcode = '22023';
    end if;
    update chat_private.keys
       set keys = p_keys, backup = p_backup, rotation_hash = p_rotation_hash
     where user_id = v_uid and keys = p_expected and rotation_hash = v_old_hash;
    if not found then
      raise exception 'Current chat key proof required' using errcode = '42501';
    end if;
  end if;
  if not found then
    raise exception 'Chat keys changed' using errcode = 'P7503';
  end if;
end;
$$;

create function public.chat_key_backup()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('keys', k.keys, 'backup', k.backup)
  from chat_private.keys k where k.user_id = (select auth.uid());
$$;

-- An admin's ability to manage a private channel isn't membership in it.
create function chat_private.recipients(p_channel_id uuid)
returns table (user_id uuid) language sql stable set search_path = '' as $$
  select m.user_id
  from public.chat_channels c
  join public.club_members m on m.club_id = c.club_id and m.status in ('active', 'paused')
  where c.id = p_channel_id and (c.expires_at is null or c.expires_at > statement_timestamp())
    and ((c.visibility = 'everyone' and c.kind <> 'direct') or exists (
      select 1 from public.chat_channel_members cm
      where cm.channel_id = c.id and cm.user_id = m.user_id and cm.is_member
    ));
$$;

create function public.chat_key_roster(p_channel_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_roster jsonb;
begin
  select jsonb_object_agg(r.user_id, k.keys) into v_roster
    from chat_private.recipients(p_channel_id) r
    left join chat_private.keys k on k.user_id = r.user_id;
  if not coalesce(v_roster ? auth.uid()::text, false) then
    raise exception 'Channel not found' using errcode = '42501';
  end if;
  return v_roster;
end;
$$;

-- No client permission to turn off protection. The last migration closes
-- admission for legacy writes after all encrypted RPCs have been installed.
alter table public.chat_channels add column sealed_only boolean not null default false;
grant select (sealed_only) on public.chat_channels to authenticated;

-- Old schedulers store plaintext. Serialize admission with encryption policy changes.
-- At delivery, message_write also checks the lock for previously queued messages.
create function chat_private.guard_schedule()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if (select sealed_only from public.chat_channels where id = new.channel_id for share) then
    raise exception 'Encrypted messages required' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger chat_guard_schedule before insert on public.chat_scheduled_messages
  for each row execute function chat_private.guard_schedule();

-- Allow the author to remove an old draft even after a blocked delivery.
create or replace function public.cancel_scheduled_message(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from public.chat_scheduled_messages
   where id = p_id and user_id = (select auth.uid()) and status in ('pending', 'failed');
  if not found then
    raise exception 'Scheduled message not found' using errcode = 'P0001';
  end if;
end;
$$;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('chat-sealed', 'chat-sealed', false, 25165824, array['application/octet-stream']);

-- The same storage gate applies to both the legacy photo bucket and new
-- encrypted files. Only call this after the file's normal access checks.
create function chat_private.can_open_gamble(p_message uuid, p_sender uuid, p_setter uuid)
returns boolean language sql stable set search_path = '' as $$
  select auth.uid() is not null and (
    p_sender is not distinct from auth.uid() or p_setter is not distinct from auth.uid()
    or exists (select 1 from public.chat_gamble_bets b
               where b.message_id = p_message and b.user_id = auth.uid())
    or exists (select 1 from public.chat_gamble_opens o
               where o.message_id = p_message and o.user_id = auth.uid())
  );
$$;

create function public.can_access_chat_sealed(p_name text, p_write boolean)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare
  v_uuid constant text := '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  v_channel uuid;
  v_client uuid;
begin
  if p_name is null or p_name !~ ('^' || v_uuid || '/' || v_uuid || '/' || v_uuid || '/[01]\.bin$') then
    return false;
  end if;
  v_channel := split_part(p_name, '/', 1)::uuid;
  v_client := split_part(p_name, '/', 3)::uuid;
  if not exists (select 1 from chat_private.recipients(v_channel) where user_id = auth.uid()) then
    return false;
  end if;
  if p_write then
    return split_part(p_name, '/', 2) = auth.uid()::text
      and exists (select 1 from public.chat_channels c where c.id = v_channel and not c.is_archived
                  and (c.kind <> 'announcements' or public.is_club_admin(c.club_id)));
  end if;
  return exists (
    select 1 from public.chat_messages m join public.chat_channels c on c.id = m.channel_id
    where m.client_id = v_client and m.channel_id = v_channel and m.deleted_at is null
      and m.payload ? 'sealed' and (m.payload->'paths') ? p_name
      and not exists (
        select 1 from public.chat_gambles g where g.message_id = m.id
          and not chat_private.can_open_gamble(m.id, m.sender_id, g.created_by)
      )
      and (not m.view_once or m.sender_id = auth.uid() or exists (
        select 1 from public.chat_hidden_views v where v.message_id = m.id
          and v.user_id = auth.uid() and v.opened_at > statement_timestamp() - interval '2 minutes'
      ))
      and (m.expires_at is null or m.expires_at > statement_timestamp())
      and (c.kind <> 'direct' or m.created_at > statement_timestamp() - interval '24 hours')
  );
end;
$$;

create policy "sealed upload to sender folder" on storage.objects for insert to authenticated
  with check (bucket_id = 'chat-sealed' and public.can_access_chat_sealed(name, true));
create policy "sealed files of visible messages" on storage.objects for select to authenticated
  using (bucket_id = 'chat-sealed' and public.can_access_chat_sealed(name, false));

-- Keep 8.6's hidden-photo storage checks until legacy_chat_lifecycle
-- adds reference, deletion and expiry checks.

-- The existing send_message_before path owns timers, replies, read state, pushes
-- and idempotency. Pass the request to its INSERT in transaction-local state, as
-- for big emoji. Treat that state as input, never as proof of authorization.
create function chat_private.message_write()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb;
  v_roster jsonb;
  v_channel public.chat_channels;
  v_prefix text;
  v_path text;
  v_index int;
begin
  if new.kind <> 'user' then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if new.deleted_at is not null then
      if old.payload ? 'sealed' then new.sealed_live_until := null; end if;
      new.payload := '{}';
      return new;
    end if;
    if old.payload ? 'sealed' then
      -- Only the version-checked RPC can replace the encrypted content.
      if current_setting('gg.sealed_edit', true) = old.id::text
         and old.sender_id = auth.uid() and new.body = old.body
         and new.location is null and new.photos = old.photos
         and new.payload ? 'sealed' then
        return new;
      end if;
      raise exception 'Encrypted messages cannot be edited' using errcode = '42501';
    end if;
  end if;
  if tg_op = 'INSERT' then
    v_request := nullif(current_setting('gg.sealed_request', true), '')::jsonb;
  end if;
  if v_request is null then
    select * into v_channel from public.chat_channels where id = new.channel_id for share;
    if v_channel.sealed_only then
      raise exception 'Encrypted messages required' using errcode = '42501';
    end if;
    return new;
  end if;

  if new.client_id is null or new.sender_id is distinct from auth.uid()
     or new.body <> 'Encrypted message' or new.photos <> '[]' or new.location is not null
     or new.forwarded or new.emoji_size is not null
     or jsonb_typeof(v_request->'sealed') is distinct from 'string'
     or octet_length(v_request->>'sealed') > 524288
     or v_request->>'sealed' !~ '^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'
     or jsonb_typeof(v_request->'paths') is distinct from 'array'
     or jsonb_array_length(v_request->'paths') > 2 then
    raise exception 'Invalid encrypted message' using errcode = '22023';
  end if;

  -- Hold the channel and current membership and key rows through commit.
  -- An unenrolled group member is included as null in the observed roster.
  select * into v_channel from public.chat_channels where id = new.channel_id for no key update;
  insert into chat_private.accepted_sealed_sends (channel_id, sender_id, client_id)
    values (new.channel_id, new.sender_id, new.client_id)
    on conflict do nothing;
  if not found then
    raise exception 'Encrypted message was already sent and removed' using errcode = 'P7504';
  end if;
  perform 1 from public.club_members m
    where m.club_id = new.club_id order by m.user_id for share;
  perform 1 from chat_private.keys k join chat_private.recipients(new.channel_id) r using (user_id)
    order by k.user_id for share of k;
  v_roster := public.chat_key_roster(new.channel_id);
  if v_roster is distinct from v_request->'roster'
     or coalesce(jsonb_typeof(v_roster->auth.uid()::text), 'null') <> 'object'
     or (v_channel.kind = 'direct' and (
       select count(*) <> 2 or count(*) filter (where value = 'null'::jsonb) > 0
         from jsonb_each(v_roster)
     )) then
    raise exception 'Chat members or keys changed' using errcode = 'P7502';
  end if;

  if exists (select 1 from unnest(new.mentions) u
             where coalesce(jsonb_typeof(v_roster->(u::text)), 'null') <> 'object') then
    raise exception 'A mentioned member is not enrolled' using errcode = 'P7502';
  end if;
  if v_request->>'minutes' is not null then
    -- Concurrent starts for one account cannot leave two running pins.
    perform pg_advisory_xact_lock(hashtextextended('live:' || new.sender_id, 0));
    update public.chat_messages set live_until = clock_timestamp()
      where sender_id = new.sender_id and live_until > clock_timestamp();
    update public.chat_messages set sealed_live_until = clock_timestamp()
      where sender_id = new.sender_id and sealed_live_until > clock_timestamp();
    new.sealed_live_until := clock_timestamp() + make_interval(mins => (v_request->>'minutes')::integer);
  end if;
  v_prefix := new.channel_id || '/' || new.sender_id || '/' || new.client_id || '/';
  for v_path, v_index in
    select value, ordinality - 1 from jsonb_array_elements_text(v_request->'paths') with ordinality
  loop
    if v_path is distinct from v_prefix || v_index || '.bin'
       or not exists (select 1 from storage.objects o where o.bucket_id = 'chat-sealed'
          and o.name = v_path and o.created_at > clock_timestamp() - interval '1 day')
       or exists (select 1 from public.storage_cleanup where bucket = 'chat-sealed' and name = v_path) then
      raise exception 'Invalid encrypted attachment' using errcode = '22023';
    end if;
  end loop;

  -- A reply's FK becomes NULL when the parent expires. Preserve its original
  -- signed context so the remaining envelope can still be authenticated.
  -- A recipient may open history for the first time after the sender leaves.
  -- Save only the signing public key from the locked, validated roster.
  new.payload := jsonb_build_object('sealed', v_request->'sealed', 'paths', v_request->'paths',
                                    'sender_sig', v_roster->(new.sender_id::text)->'sig',
                                    'reply_to', new.reply_to);
  -- The file name and the presentation flags are routing metadata. The
  -- actual attachment type, keys, caption and dimensions stay encrypted.
  if (v_request->>'visual')::boolean then
    new.payload := new.payload || '{"visual":true}'::jsonb;
    new.view_once := (v_request->>'view_once')::boolean;
    if new.view_once then
      new.expires_at := now() + interval '7 days';
    elsif (v_request->>'gift')::boolean then
      new.gift := true;
      new.payload := new.payload || '{"requested_gift":true}'::jsonb;
    elsif v_channel.kind <> 'direct' then
      new.gift := exists (select 1 from public.gift_photo_members g
                           where g.club_id = new.club_id and g.user_id = new.sender_id);
    end if;
  end if;
  return new;
end;
$$;
create trigger chat_messages_sealed before insert or update of body, edited_at, location, photos, payload, deleted_at
  on public.chat_messages for each row execute function chat_private.message_write();

create function public.send_sealed_message(
  p_channel_id uuid, p_client_id uuid, p_envelope text, p_roster jsonb, p_deadline timestamptz,
  p_reply_to uuid default null, p_expires_in integer default null, p_paths text[] default '{}',
  p_mentions uuid[] default '{}', p_live_minutes integer default null,
  p_view_once boolean default false, p_gift boolean default false, p_visual boolean default false,
  p_photo boolean default false, p_gamble jsonb default null
)
returns public.chat_messages language plpgsql security definer set search_path = '' as $$
declare
  v_msg public.chat_messages;
begin
  if p_client_id is null or p_envelope is null or octet_length(p_envelope) > 524288
     or p_paths is null or cardinality(p_paths) > 2
     or p_view_once is null or p_gift is null or p_visual is null
     or (p_visual and cardinality(p_paths) = 0)
     or p_photo is null or (p_photo and not p_visual)
     or (p_gamble is not null and (not p_gift or p_expires_in is not null
          or jsonb_typeof(p_gamble) <> 'object' or octet_length(p_gamble::text) > 4096))
     or ((p_view_once or p_gift) and not p_visual)
     or (p_view_once and (p_gift or p_expires_in is not null))
     or cardinality(p_mentions) > 20
     or (p_live_minutes is not null and (p_live_minutes not in (15,60)
          or cardinality(p_paths) > 0 or p_expires_in is not null)) then
    raise exception 'Invalid encrypted message' using errcode = '22023';
  end if;
  -- The underlying deduplication path skips INSERT and its authorization checks.
  -- Lock the channel and caller's club membership, then recheck the picked audience.
  perform 1 from public.chat_channels c
    join public.club_members m on m.club_id = c.club_id and m.user_id = auth.uid()
    where c.id = p_channel_id and m.status in ('active', 'paused')
    for no key update of c for share of m;
  if not found or not exists (select 1 from chat_private.recipients(p_channel_id) where user_id = auth.uid()) then
    raise exception 'Channel not found' using errcode = '42501';
  end if;
  if exists (select 1 from chat_private.accepted_sealed_sends
              where channel_id = p_channel_id and sender_id = auth.uid() and client_id = p_client_id) then
    -- Check before send_message validates replies or paths. It must not turn
    -- a retry of a cleared message into a pending send with a new client ID.
    -- Hold a surviving row against deletion while send_message deduplicates.
    perform 1 from public.chat_messages
      where client_id = p_client_id and channel_id = p_channel_id and sender_id = auth.uid()
        and deleted_at is null and payload ? 'sealed'
      for share;
    if not found then
      raise exception 'Encrypted message was already sent and removed' using errcode = 'P7504';
    end if;
  end if;
  perform set_config('gg.sealed_request', jsonb_build_object(
    'sealed', p_envelope, 'paths', p_paths, 'roster', p_roster, 'minutes', p_live_minutes,
    'view_once', p_view_once, 'gift', p_gift, 'visual', p_visual,
    'photo', p_photo, 'gamble', p_gamble)::text, true);
  v_msg := public.send_message_before(p_deadline, p_channel_id, 'Encrypted message', p_client_id,
    '[]', p_mentions, false, p_reply_to, p_expires_in);
  perform set_config('gg.sealed_request', '', true);

  -- Only an INSERT needs the current roster (checked in message_write). An exact
  -- retry can recover a lost response after a recipient leaves or rotates keys.
  if v_msg.channel_id is distinct from p_channel_id or v_msg.client_id is distinct from p_client_id
     or v_msg.sender_id is distinct from auth.uid()
     or v_msg.payload->'paths' is distinct from to_jsonb(p_paths)
     or v_msg.view_once is distinct from p_view_once
     or (v_msg.payload ? 'visual') is distinct from p_visual
     or (v_msg.payload ? 'requested_gift') is distinct from p_gift
     or v_msg.payload->'reply_to' is distinct from coalesce(to_jsonb(p_reply_to), 'null'::jsonb)
     or (v_msg.sealed_live_until is null) <> (p_live_minutes is null)
     -- Edits may race a retry of the original send. Never restore an old version.
     or coalesce(v_msg.payload->>'initial_hash',
                 encode(extensions.digest(v_msg.payload->>'sealed','sha256'),'hex'))
        is distinct from encode(extensions.digest(p_envelope,'sha256'),'hex') then
    raise exception 'Duplicate request' using errcode = '42501';
  end if;
  -- A retry must not attach a new question to a previous photo. The INSERT
  -- trigger owns the game and updates the administrator's counter exactly once.
  if p_gamble is not null and not exists (
    select 1 from public.chat_gambles g where g.message_id = v_msg.id
      and g.created_by = v_msg.sender_id and g.question = btrim(p_gamble->>'question')
      and g.option_a = btrim(p_gamble->>'option_a') and g.option_b = btrim(p_gamble->>'option_b')
      and g.correct = (p_gamble->>'correct')::smallint
  ) then
    raise exception 'Duplicate request' using errcode = '42501';
  end if;
  -- A membership/key lock or notification write may have waited past the deadline.
  if p_deadline <= clock_timestamp() then
    raise exception 'Message send deadline expired' using errcode = 'P7501';
  end if;
  return v_msg;
end;
$$;

-- Replace a signed envelope without changing the message ID, reply, files,
-- expiry or read state. Never keep a trail of previous live coordinates.
create function public.revise_sealed_message(
  p_message_id uuid, p_version integer, p_envelope text, p_roster jsonb,
  p_live boolean default false
)
returns public.chat_messages language plpgsql security definer set search_path = '' as $$
declare
  v_msg public.chat_messages;
  v_channel public.chat_channels;
  v_version integer;
  v_now timestamptz;
begin
  if p_version is null or p_version < 0 or p_live is null or p_envelope is null
     or octet_length(p_envelope) > 524288
     or p_envelope !~ '^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$' then
    raise exception 'Invalid encrypted update' using errcode = '22023';
  end if;
  select c.* into v_channel from public.chat_channels c
    join public.chat_messages m on m.channel_id = c.id
   where m.id = p_message_id and m.sender_id = auth.uid()
   for no key update of c;
  if not found or v_channel.is_archived or
     (v_channel.kind = 'announcements' and not public.is_club_admin(v_channel.club_id)) then
    raise exception 'Message not available' using errcode = '42501';
  end if;
  perform 1 from public.club_members m where m.club_id = v_channel.club_id order by m.user_id for share;
  perform 1 from chat_private.keys k join chat_private.recipients(v_channel.id) r using(user_id)
    order by k.user_id for share of k;
  if p_roster is distinct from public.chat_key_roster(v_channel.id) then
    raise exception 'Chat members or keys changed' using errcode = 'P7502';
  end if;
  select * into v_msg from public.chat_messages
   where id = p_message_id and sender_id = auth.uid() and channel_id = v_channel.id
     and kind = 'user' and deleted_at is null and payload ? 'sealed' for update;
  v_now := clock_timestamp();
  if v_msg.id is null or v_msg.view_once or (v_msg.expires_at is not null and v_msg.expires_at <= v_now)
     or p_live <> (v_msg.sealed_live_until is not null) or (p_live and v_msg.sealed_live_until <= v_now)
     or v_msg.payload->'sender_sig' is distinct from p_roster->(auth.uid()::text)->'sig' then
    raise exception 'Message not available' using errcode = '42501';
  end if;
  v_version := coalesce((v_msg.payload->>'version')::integer, 0);
  if p_version <> v_version then
    raise exception 'Message changed. Open the latest version.' using errcode = 'P7503';
  end if;
  if not p_live then
    insert into public.chat_message_edits(message_id, channel_id, club_id, body, sealed_envelope, edited_at)
      values (v_msg.id, v_msg.channel_id, v_msg.club_id, 'Encrypted message', v_msg.payload->>'sealed', v_now);
  end if;
  perform set_config('gg.sealed_edit', v_msg.id::text, true);
  update public.chat_messages
     set payload = payload || jsonb_build_object('sealed', p_envelope, 'version', v_version + 1,
          'initial_hash', coalesce(payload->>'initial_hash', encode(extensions.digest(payload->>'sealed','sha256'),'hex'))),
         edited_at = case when p_live then edited_at else v_now end
   where id = v_msg.id returning * into v_msg;
  perform set_config('gg.sealed_edit', '', true);
  return v_msg;
end;
$$;

-- A soft delete removes the envelope, so read its file paths from OLD.
create function chat_private.queue_soft_deleted_files()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.storage_cleanup (bucket, name)
    select 'chat-sealed', value from jsonb_array_elements_text(old.payload->'paths')
    on conflict do nothing;
  if found then
    perform public.kick_push_dispatch();
  end if;
  return null;
end;
$$;
create trigger chat_messages_queue_soft_deleted_files after update of deleted_at on public.chat_messages
  for each row when (old.payload ? 'sealed' and new.deleted_at is not null)
  execute function chat_private.queue_soft_deleted_files();

-- Timers, channel removal and the 8.0 channel clears can hard-delete many
-- messages together. Queue all of their files and kick the dispatcher once.
create function chat_private.queue_deleted_files()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.storage_cleanup (bucket, name)
    select 'chat-sealed', file.value
      from deleted_messages m
      cross join lateral jsonb_array_elements_text(m.payload->'paths') file
     where m.payload ? 'sealed'
    on conflict do nothing;
  if found then
    perform public.kick_push_dispatch();
  end if;
  return null;
end;
$$;
create trigger chat_messages_queue_deleted_files after delete on public.chat_messages
  referencing old table as deleted_messages
  for each statement execute function chat_private.queue_deleted_files();

-- Include abandoned sealed uploads in the existing daily cleanup.
create or replace function public.run_cleanup()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_notes  int;
  v_deliv  int;
  v_tokens int;
  v_photos int;
begin
  delete from public.notifications
   where (read_at is not null and read_at < now() - interval '90 days')
      or created_at < now() - interval '180 days';
  get diagnostics v_notes = row_count;
  delete from public.notification_deliveries
   where created_at < now() - interval '7 days' and status <> 'held';
  get diagnostics v_deliv = row_count;
  delete from public.push_action_tokens where expires_at < now();
  -- "Latest activity" on Home only looks back a month.
  delete from public.club_activity where created_at < now() - interval '30 days';
  get diagnostics v_tokens = row_count;
  delete from chat_private.accepted_sealed_sends where accepted_at < now() - interval '3 days';

  -- Abandoned uploads. Look up sealed references via the unique client_id index.
  insert into public.storage_cleanup (bucket, name)
  select o.bucket_id, o.name
    from storage.objects o
   where o.created_at < now() - interval '1 day'
     and ((o.bucket_id = 'chat-photos' and not exists (
            select 1 from public.chat_messages m
             where m.photos @> jsonb_build_array(jsonb_build_object('path', o.name))))
       or (o.bucket_id = 'chat-sealed' and not exists (
            select 1 from public.chat_messages m
             where m.client_id = case when pg_input_is_valid(split_part(o.name, '/', 3), 'uuid')
                                      then split_part(o.name, '/', 3)::uuid end
               and (m.payload->'paths') ? o.name)))
  on conflict (bucket, name) do nothing;
  get diagnostics v_photos = row_count;
  if v_photos > 0 then
    perform public.kick_push_dispatch();
  end if;

  return jsonb_build_object('notifications', v_notes, 'deliveries', v_deliv,
                            'tokens', v_tokens, 'photos', v_photos);
end;
$function$
;

-- Exclude envelopes before the 50-result limit. Ordinary search remains subject to RLS.
create or replace function public.search_messages(p_club_id uuid, p_query text, p_channel_id uuid default null)
returns table (id uuid, channel_id uuid, sender_id uuid, body text, created_at timestamptz)
language sql
stable
security invoker
set search_path = ''
as $$
  select m.id, m.channel_id, m.sender_id, m.body, m.created_at
    from public.chat_messages m
   where length(btrim(coalesce(p_query, ''))) >= 2
     and m.club_id = p_club_id
     and (p_channel_id is null or m.channel_id = p_channel_id)
     and m.kind = 'user' and m.deleted_at is null
     and not (m.payload ? 'sealed')
     and not (m.body ~ '^ggenc1\.[A-Za-z0-9_-]+\.\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$')
     and m.body ilike '%' || replace(replace(replace(btrim(p_query), '\', '\\'), '%', '\%'), '_', '\_') || '%'
   order by m.created_at desc
   limit 50;
$$;

revoke all on all functions in schema chat_private from public, anon, authenticated;
revoke all on function public.run_cleanup() from public, anon, authenticated;
revoke all on function
  public.chat_key_set(jsonb, text, text, jsonb, text), public.chat_key_backup(), public.chat_key_roster(uuid),
  public.send_sealed_message(uuid, uuid, text, jsonb, timestamptz, uuid, integer, text[], uuid[], integer, boolean, boolean, boolean, boolean, jsonb),
  public.revise_sealed_message(uuid, integer, text, jsonb, boolean),
  public.can_access_chat_sealed(text, boolean), public.can_access_chat_photo(text, boolean),
  public.search_messages(uuid, text, uuid)
from public, anon;
grant execute on function
  public.chat_key_set(jsonb, text, text, jsonb, text), public.chat_key_backup(), public.chat_key_roster(uuid),
  public.send_sealed_message(uuid, uuid, text, jsonb, timestamptz, uuid, integer, text[], uuid[], integer, boolean, boolean, boolean, boolean, jsonb),
  public.revise_sealed_message(uuid, integer, text, jsonb, boolean),
  public.can_access_chat_sealed(text, boolean), public.can_access_chat_photo(text, boolean),
  public.search_messages(uuid, text, uuid)
to authenticated;
