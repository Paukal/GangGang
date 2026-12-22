-- Reject stale sends before the existing send logic can write or deduplicate them.
create function public.send_message_before(p_deadline timestamptz, p_channel_id uuid, p_body text,
  p_client_id uuid default null, p_photos jsonb default '[]', p_mentions uuid[] default '{}',
  p_forwarded boolean default false, p_reply_to uuid default null, p_expires_in integer default null)
returns public.chat_messages
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_deadline is null or not pg_catalog.isfinite(p_deadline) or p_deadline <= pg_catalog.clock_timestamp() then
    raise exception 'Message send deadline expired' using errcode = 'P7501';
  end if;

  return public.send_message(p_channel_id, p_body, p_client_id, p_photos, p_mentions,
    p_forwarded, p_reply_to, p_expires_in);
end;
$$;

revoke all on function public.send_message_before(timestamptz, uuid, text, uuid, jsonb, uuid[], boolean, uuid, integer) from public, anon;
grant execute on function public.send_message_before(timestamptz, uuid, text, uuid, jsonb, uuid[], boolean, uuid, integer) to authenticated;
