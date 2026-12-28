-- Cut over existing and future chats together, after installing the encrypted
-- send, edit, upload and scheduler paths. This includes direct and archived
-- rooms, so even reopening an old room can never permit a plaintext send.
alter table public.chat_channels alter column sealed_only set default true;
update public.chat_channels set sealed_only = true where not sealed_only;
alter table public.chat_channels add constraint chat_channels_require_encryption check (sealed_only);

-- Only the sender's device can encrypt these. Keep the text for its owner to
-- review and reschedule, without allowing the worker to deliver plaintext.
update public.chat_scheduled_messages
   set status = 'failed', error = 'Open the updated app and reschedule this message to encrypt it.'
 where status = 'pending' and sealed_envelope is null;
update public.chat_messages set live_until = now() where live_until > now();

-- For sealed photos, opening grants a short storage read window. No plaintext
-- path or key is returned. The client already has the encrypted file metadata.
create or replace function public.open_hidden_photo(p_message_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_msg public.chat_messages;
  v_opened uuid[];
begin
  select * into v_msg from public.chat_messages where id = p_message_id for update;
  if v_msg.id is null or v_msg.deleted_at is not null or not v_msg.view_once
     or v_msg.expires_at <= statement_timestamp()
     or not exists (select 1 from chat_private.recipients(v_msg.channel_id) where user_id = v_uid)
     or not coalesce(public.can_see_channel(v_msg.channel_id), false) then
    raise exception 'This photo is gone' using errcode = 'P0001';
  end if;
  if v_msg.sender_id = v_uid then
    raise exception 'You sent this photo' using errcode = 'P0001';
  end if;
  if v_uid = any (v_msg.opened_by) then
    raise exception 'You already opened this photo' using errcode = 'P0001';
  end if;

  insert into public.chat_hidden_views (message_id, user_id) values (v_msg.id, v_uid)
  on conflict do nothing;
  v_opened := v_msg.opened_by || v_uid;
  update public.chat_messages
     set opened_by = v_opened,
         -- Everyone who can see it has opened it: gone in a minute.
         expires_at = case
           when not exists (select 1 from unnest(public.channel_audience(v_msg.channel_id)) u
                             where u is distinct from v_msg.sender_id and not (u = any (v_opened)))
             then least(coalesce(expires_at, 'infinity'::timestamptz), now() + interval '1 minute')
           else expires_at end
   where id = v_msg.id;
  return v_msg.photos;
end;
$$;

create or replace function public.set_message_gift(p_message_id uuid, p_gift boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_msg public.chat_messages;
begin
  select * into v_msg from public.chat_messages where id = p_message_id for update;
  -- The sender can wrap or unwrap their own photos; admins anyone's.
  if v_msg.id is null or not coalesce(public.can_see_channel(v_msg.channel_id), false)
     or (v_msg.payload ? 'sealed' and not exists (
       select 1 from chat_private.recipients(v_msg.channel_id) where user_id = auth.uid()))
     or not coalesce(v_msg.sender_id = auth.uid() or public.is_club_admin(v_msg.club_id), false) then
    raise exception 'You can only wrap your own photos' using errcode = '42501';
  end if;
  if v_msg.deleted_at is not null or v_msg.view_once or v_msg.expires_at <= statement_timestamp()
     or (v_msg.created_at <= statement_timestamp() - interval '24 hours'
         and exists (select 1 from public.chat_channels where id = v_msg.channel_id and kind = 'direct'))
     or (v_msg.photos = '[]'::jsonb and not (v_msg.payload ? 'visual'))
     or v_msg.photos @> '[{"kind":"audio"}]' then
    raise exception 'Only photos and videos can be wrapped' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.chat_gambles g where g.message_id = v_msg.id) then
    raise exception 'Gamble surprises stay wrapped' using errcode = 'P0001';
  end if;
  update public.chat_messages set gift = coalesce(p_gift, false) where id = v_msg.id;
end;
$$;

revoke all on function public.open_hidden_photo(uuid), public.set_message_gift(uuid, boolean)
  from public, anon;
grant execute on function public.open_hidden_photo(uuid), public.set_message_gift(uuid, boolean)
  to authenticated;
