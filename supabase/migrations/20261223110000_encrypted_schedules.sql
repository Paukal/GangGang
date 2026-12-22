-- A schedule stores an already signed message and a digest of its audience.
-- The old text column holds only a placeholder for older clients. Existing
-- schedules keep their original delivery rules.
alter table public.chat_scheduled_messages
  add column sealed_client_id uuid,
  add column sealed_envelope text,
  add column sealed_roster_hash text,
  add constraint chat_schedule_payload_check check (
    (sealed_client_id is null and sealed_envelope is null and sealed_roster_hash is null)
    or (sealed_client_id is not null and sealed_envelope is not null and sealed_roster_hash is not null
        and body = 'Encrypted message')
  );
create unique index chat_scheduled_sealed_client_idx
  on public.chat_scheduled_messages (user_id, sealed_client_id) where sealed_client_id is not null;

create or replace function chat_private.guard_schedule()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.sealed_envelope is null and
     (select sealed_only from public.chat_channels where id = new.channel_id for share) then
    raise exception 'Encrypted messages required' using errcode = '42501';
  end if;
  return new;
end;
$$;

create function public.schedule_sealed_message(
  p_channel_id uuid, p_client_id uuid, p_envelope text, p_roster jsonb,
  p_send_at timestamptz, p_replace_id uuid default null, p_mentions uuid[] default '{}'
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_channel public.chat_channels;
  v_existing public.chat_scheduled_messages;
  v_hash text := encode(extensions.digest(p_roster::text, 'sha256'), 'hex');
  v_id uuid;
begin
  if v_uid is null or not coalesce(public.can_see_channel(p_channel_id), false) then
    raise exception 'Channel not found' using errcode = '42501';
  end if;
  if p_client_id is null or p_envelope is null or octet_length(p_envelope) > 524288
     or p_envelope !~ '^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'
     or p_mentions is null or cardinality(p_mentions) > 20 then
    raise exception 'Invalid encrypted schedule' using errcode = '22023';
  end if;

  -- Serialize a retry and a concurrent edit by the same sender.
  perform pg_advisory_xact_lock(hashtextextended('chat schedule ' || v_uid::text, 0));
  select * into v_existing from public.chat_scheduled_messages
    where user_id = v_uid and sealed_client_id = p_client_id for update;
  if found then
    if v_existing.channel_id = p_channel_id and v_existing.send_at = p_send_at
       and v_existing.sealed_envelope = p_envelope and v_existing.sealed_roster_hash = v_hash
       and v_existing.mentions = p_mentions then
      return v_existing.id;
    end if;
    raise exception 'Schedule request changed' using errcode = '22023';
  end if;
  if p_send_at is null or p_send_at < now() + interval '1 minute'
     or p_send_at > now() + interval '30 days' then
    raise exception 'Pick a time between one minute and 30 days from now' using errcode = '22023';
  end if;

  -- Every edit gets a fresh ID. A stale tab cannot replace a newer edit or
  -- a message that the worker has already sent. Errors roll the removal back.
  if p_replace_id is not null then
    delete from public.chat_scheduled_messages
      where id = p_replace_id and channel_id = p_channel_id and user_id = v_uid
        and status in ('pending', 'failed');
    if not found then
      raise exception 'Schedule changed. Check the chat before trying again.' using errcode = 'P0001';
    end if;
  end if;
  select * into v_channel from public.chat_channels where id = p_channel_id for share;
  if not found or v_channel.is_archived
     or (v_channel.kind = 'announcements' and not coalesce(public.is_club_admin(v_channel.club_id),false))
     or v_channel.expires_at <= p_send_at then
    raise exception 'Cannot schedule a message here' using errcode = '42501';
  end if;
  if p_roster is distinct from public.chat_key_roster(p_channel_id)
     or jsonb_typeof(p_roster->(v_uid::text)) is distinct from 'object'
     or (v_channel.kind = 'direct' and (
       select count(*) <> 2 or count(*) filter (where value = 'null'::jsonb) > 0
         from jsonb_each(p_roster)
     )) then
    raise exception 'Chat members or keys changed' using errcode = 'P7502';
  end if;
  if exists (select 1 from unnest(p_mentions) u where u is null or u = v_uid
      or v_channel.kind = 'direct' or jsonb_typeof(p_roster->(u::text)) is distinct from 'object') then
    raise exception 'Check mentioned members' using errcode = '22023';
  end if;
  if (select count(*) from public.chat_scheduled_messages
      where user_id = v_uid and status = 'pending') >= 20 then
    raise exception 'You already have 20 scheduled messages' using errcode = 'P0001';
  end if;
  insert into public.chat_scheduled_messages
    (club_id,channel_id,user_id,body,mentions,send_at,sealed_client_id,sealed_envelope,sealed_roster_hash)
    values (v_channel.club_id,p_channel_id,v_uid,'Encrypted message',p_mentions,p_send_at,
            p_client_id,p_envelope,v_hash)
    returning id into v_id;
  return v_id;
end;
$$;

-- Keep the existing cron job. Rebuild the public directory just in time and
-- send only when every membership and public key still matches the snapshot.
create or replace function public.send_scheduled_messages(p_now timestamptz default now())
returns int language plpgsql security definer set search_path = '' as $$
declare
  v_row public.chat_scheduled_messages;
  v_msg public.chat_messages;
  v_roster jsonb;
  v_sent int := 0;
  v_claims text := current_setting('request.jwt.claims', true);
begin
  for v_row in
    select * from public.chat_scheduled_messages
     where status = 'pending' and send_at <= p_now
     order by send_at limit 200 for update skip locked
  loop
    begin
      perform set_config('request.jwt.claims',
        json_build_object('sub', v_row.user_id, 'role', 'authenticated')::text, true);
      if v_row.sealed_envelope is null then
        v_msg := public.send_message(v_row.channel_id, v_row.body, null, '[]', v_row.mentions);
      else
        v_roster := public.chat_key_roster(v_row.channel_id);
        if encode(extensions.digest(v_roster::text, 'sha256'), 'hex') is distinct from v_row.sealed_roster_hash then
          raise exception 'Chat members or keys changed' using errcode = 'P7502';
        end if;
        -- send_sealed_message checks the supplied directory again under lock.
        v_msg := public.send_sealed_message(v_row.channel_id, v_row.sealed_client_id,
          v_row.sealed_envelope, v_roster, clock_timestamp() + interval '1 minute',
          p_mentions => v_row.mentions);
      end if;
      -- Don't keep a second copy of the message after delivery.
      update public.chat_scheduled_messages
         set status = 'sent', message_id = v_msg.id, sealed_client_id = null,
             sealed_envelope = null, sealed_roster_hash = null
       where id = v_row.id;
      v_sent := v_sent + 1;
    exception when others then
      update public.chat_scheduled_messages
         set status = 'failed', error = case when v_row.sealed_envelope is null then left(sqlerrm, 300)
                                            else sqlstate end
       where id = v_row.id;
    end;
  end loop;
  perform set_config('request.jwt.claims', coalesce(v_claims,''), true);
  return v_sent;
end;
$$;

revoke all on function chat_private.guard_schedule(), public.send_scheduled_messages(timestamptz)
  from public, anon, authenticated;
revoke all on function public.schedule_sealed_message(uuid, uuid, text, jsonb, timestamptz, uuid, uuid[])
  from public, anon, authenticated;
grant execute on function public.schedule_sealed_message(uuid, uuid, text, jsonb, timestamptz, uuid, uuid[])
  to authenticated;
