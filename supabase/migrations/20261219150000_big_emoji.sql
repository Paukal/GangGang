-- Big emoji (2026-12-19): hold the quick-emoji button to send it larger, like Messenger.
-- chat_messages.emoji_size: null = normal, 1–3 = small / medium / big. Set only by
-- send_big_emoji (through a transaction-local setting read when the row is inserted, so the
-- message arrives big in one realtime event); editing the text clears it.

alter table public.chat_messages
  add column emoji_size smallint check (emoji_size between 1 and 3);

-- Insert: take the size send_big_emoji asked for (clients can't set this setting themselves).
create function public.chat_messages_emoji_size()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.emoji_size := nullif(current_setting('gg.emoji_size', true), '')::smallint;
  return new;
end;
$$;

create trigger chat_messages_emoji_size
  before insert on public.chat_messages
  for each row execute function public.chat_messages_emoji_size();

-- Editing the body turns a big emoji back into a normal message.
create function public.chat_messages_clear_emoji_size()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.body is distinct from old.body then
    new.emoji_size := null;
  end if;
  return new;
end;
$$;

create trigger chat_messages_clear_emoji_size
  before update of body on public.chat_messages
  for each row execute function public.chat_messages_clear_emoji_size();

-- Send one emoji at a size (1–3). Same rules, idempotency and notifications as send_message.
create function public.send_big_emoji(p_channel_id uuid, p_emoji text, p_size smallint, p_client_id uuid default null)
returns public.chat_messages
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_emoji text := btrim(coalesce(p_emoji, ''));
  v_msg   public.chat_messages;
begin
  if v_emoji = '' or char_length(v_emoji) > 32 or v_emoji ~ '[[:space:]A-Za-z0-9<>"''&]' then
    raise exception 'Not an emoji' using errcode = 'P0001';
  end if;
  if p_size is null or p_size not between 1 and 3 then
    raise exception 'Size must be 1 to 3' using errcode = 'P0001';
  end if;
  perform set_config('gg.emoji_size', p_size::text, true);
  v_msg := public.send_message(p_channel_id, v_emoji, p_client_id);
  perform set_config('gg.emoji_size', '', true);
  return v_msg;
end;
$$;

revoke execute on function public.chat_messages_emoji_size() from public, anon, authenticated;
revoke execute on function public.chat_messages_clear_emoji_size() from public, anon, authenticated;
revoke execute on function public.send_big_emoji(uuid, text, smallint, uuid) from public, anon, authenticated;
grant execute on function public.send_big_emoji(uuid, text, smallint, uuid) to authenticated;
