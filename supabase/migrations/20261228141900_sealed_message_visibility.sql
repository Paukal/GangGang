-- An inline archive box is part of the signed message. Apply the same current
-- membership and retention checks to the envelope itself as to a backfill key,
-- including the gap before cleanup physically removes timed and direct rows.
create function chat_private.can_read_sealed(
  p_channel_id uuid, p_created_at timestamptz, p_expires_at timestamptz
)
returns boolean language sql stable security definer set search_path = '' as $$
  select (p_expires_at is null or p_expires_at > statement_timestamp())
    and exists (
      select 1 from public.chat_channels c
      where c.id = p_channel_id
        and (c.kind <> 'direct' or p_created_at > statement_timestamp() - interval '24 hours')
        and exists (select 1 from chat_private.recipients(c.id) r where r.user_id = (select auth.uid()))
    );
$$;
-- Only a policy needs to call this. No schema usage or RPC is exposed.
revoke all on function chat_private.can_read_sealed(uuid,timestamptz,timestamptz) from public, anon;
grant execute on function chat_private.can_read_sealed(uuid,timestamptz,timestamptz) to authenticated;

-- Keep the existing read policies, including moderation of legacy messages.
-- A former recipient who can still manage a channel loses access to ciphertext.
create policy "current recipients read live sealed messages" on public.chat_messages
  as restrictive for select to authenticated
  using (not (payload ? 'sealed') or (
    deleted_at is null and chat_private.can_read_sealed(channel_id,created_at,expires_at)
  ));
create policy "sealed edits require a visible parent" on public.chat_message_edits
  as restrictive for select to authenticated
  using (sealed_envelope is null or exists (
    select 1 from public.chat_messages m
    where m.id = message_id and m.deleted_at is null and m.payload ? 'sealed'
  ));

-- Definer RPCs bypass RLS. A legacy retry by client ID can return a sender's
-- existing row, even when the caller supplied a different channel. Validate
-- the actual returned row. A rejected edit or location change rolls back.
create function chat_private.checked_chat_return(m public.chat_messages)
returns public.chat_messages language plpgsql stable set search_path = '' as $$
begin
  if m.payload ? 'sealed' and (m.deleted_at is not null or
     not chat_private.can_read_sealed(m.channel_id,m.created_at,m.expires_at)) then
    raise exception 'Message not available' using errcode = '42501';
  end if;
  return m;
end;
$$;
revoke all on function chat_private.checked_chat_return(public.chat_messages) from public, anon, authenticated;

-- Route send_message_before, send_big_emoji and send_sealed_message through the
-- same check without copying their validation, retry or notification logic.
alter function public.send_message(uuid,text,uuid,jsonb,uuid[],boolean,uuid,integer,boolean,boolean)
  set schema chat_private;
alter function public.revise_sealed_message(uuid,integer,text,jsonb,boolean)
  set schema chat_private;
revoke all on function
  chat_private.send_message(uuid,text,uuid,jsonb,uuid[],boolean,uuid,integer,boolean,boolean),
  chat_private.revise_sealed_message(uuid,integer,text,jsonb,boolean) from public, anon, authenticated;

create function public.send_message(
  p_channel_id uuid, p_body text, p_client_id uuid default null, p_photos jsonb default '[]',
  p_mentions uuid[] default '{}', p_forwarded boolean default false, p_reply_to uuid default null,
  p_expires_in integer default null, p_view_once boolean default false, p_gift boolean default false
)
returns public.chat_messages language plpgsql security definer set search_path = '' as $$
begin
  return chat_private.checked_chat_return(chat_private.send_message(
    p_channel_id,p_body,p_client_id,p_photos,p_mentions,p_forwarded,p_reply_to,p_expires_in,p_view_once,p_gift));
end;
$$;
create function public.revise_sealed_message(
  p_message_id uuid, p_version integer, p_envelope text, p_roster jsonb, p_live boolean default false
)
returns public.chat_messages language plpgsql security definer set search_path = '' as $$
begin
  return chat_private.checked_chat_return(chat_private.revise_sealed_message(
    p_message_id,p_version,p_envelope,p_roster,p_live));
end;
$$;
revoke all on function
  public.send_message(uuid,text,uuid,jsonb,uuid[],boolean,uuid,integer,boolean,boolean),
  public.revise_sealed_message(uuid,integer,text,jsonb,boolean) from public, anon;
grant execute on function
  public.send_message(uuid,text,uuid,jsonb,uuid[],boolean,uuid,integer,boolean,boolean),
  public.revise_sealed_message(uuid,integer,text,jsonb,boolean) to authenticated;

create or replace function public.send_location(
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
  return chat_private.checked_chat_return(v_msg);
end;
$$;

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
  return chat_private.checked_chat_return(v_msg);
end;
$$;

-- Preview tickets already check the specific subscription and picked member.
-- A queued ticket must also respect the direct-chat deadline at redemption.
create or replace function public.claim_chat_preview(p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  t public.push_action_tokens;
  v_result jsonb;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{48}[.][0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    then return null; end if;
  update public.push_action_tokens set used_at = clock_timestamp()
   where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
     and action = 'preview' and expires_at > clock_timestamp() and used_at is null
   returning * into t;
  if not found then return null; end if;
  -- Recheck after dispatch, including sign-out, private channel removal,
  -- channel expiry, deletion and a switch to another account on this phone.
  select jsonb_build_object(
    'id', m.id, 'channel_id', m.channel_id, 'sender_id', m.sender_id,
    'client_id', m.client_id, 'reply_to', coalesce(m.payload->'reply_to', to_jsonb(m.reply_to)),
    'version', coalesce(m.payload->'version', '0'::jsonb), 'sealed', m.payload->'sealed'
  ) into v_result
  from public.chat_messages m
  join public.chat_channels c on c.id = m.channel_id
    and (c.kind <> 'direct' or m.created_at > statement_timestamp() - interval '24 hours')
  join public.push_subscriptions s on s.id = split_part(p_token, '.', 2)::uuid and s.user_id = t.user_id
  join public.club_members cm on cm.club_id = m.club_id and cm.user_id = t.user_id and cm.status = 'active'
  where m.id = t.target_id and m.kind = 'user' and m.sender_id <> t.user_id
    and m.payload ? 'sealed' and m.deleted_at is null and m.expires_at is null and not m.gift and not m.view_once
    and exists (select 1 from chat_private.recipients(m.channel_id) r where r.user_id = t.user_id);
  return v_result;
end;
$$;
