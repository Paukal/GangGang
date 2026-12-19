-- Club emoji fixes (2026-12-19):
-- 1. A club emoji (:name:) can be the quick emoji and be sent big (hold the button). Before,
--    send_big_emoji refused anything with letters in it.
-- 2. club_emoji joins Realtime, so a newly added emoji shows for everyone without reopening the app.

create or replace function public.send_big_emoji(p_channel_id uuid, p_emoji text, p_size smallint, p_client_id uuid default null)
returns public.chat_messages
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_emoji text := btrim(coalesce(p_emoji, ''));
  v_msg   public.chat_messages;
begin
  if v_emoji ~ '^:[a-z0-9_]{2,32}:$' then
    -- A club emoji of the chat's club.
    if not exists (
      select 1 from public.club_emoji e join public.chat_channels c on c.club_id = e.club_id
      where c.id = p_channel_id and e.name = substr(v_emoji, 2, char_length(v_emoji) - 2)
    ) then
      raise exception 'Not an emoji' using errcode = 'P0001';
    end if;
  elsif v_emoji = '' or char_length(v_emoji) > 32 or v_emoji ~ '[[:space:]A-Za-z0-9<>"''&]' then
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

alter publication supabase_realtime add table public.club_emoji;

revoke execute on function public.send_big_emoji(uuid, text, smallint, uuid) from public, anon;
grant execute on function public.send_big_emoji(uuid, text, smallint, uuid) to authenticated;
