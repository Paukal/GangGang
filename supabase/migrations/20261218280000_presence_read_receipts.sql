-- Online status and "seen by" read receipts (2026-12-18).
--
-- Online: Realtime Presence on the private topic presence:{club_id}; only club members may
--   join (policies on realtime.messages). Nothing about "online now" is stored.
-- Last seen: profiles.last_seen_at, bumped by the app every few minutes while it's open
--   (touch_last_seen), for "Active 15 min ago".
-- Seen by: members of a channel can read each other's chat_read_states (when each person
--   last read it), live through Realtime.

alter table public.profiles add column last_seen_at timestamptz;
grant select (last_seen_at) on public.profiles to authenticated;

-- Bumps your own last_seen_at (at most once a minute).
create function public.touch_last_seen()
returns void
language sql
security definer
set search_path = ''
as $$
  update public.profiles set last_seen_at = now()
   where id = (select auth.uid())
     and (last_seen_at is null or last_seen_at < now() - interval '1 minute');
$$;

-- presence:{club_id}, for members of that club.
create function public.can_use_presence_topic(p_topic text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.clubs c
    where p_topic = 'presence:' || c.id::text
      and public.is_club_member(c.id)
  );
$$;

-- Realtime checks 'presence' read access when the client listens for presence and
-- 'broadcast' read access when it doesn't; allow both on this topic. Only presence can be sent.
create policy "presence: club members receive" on realtime.messages
  for select to authenticated
  using (extension in ('presence', 'broadcast') and public.can_use_presence_topic((select realtime.topic())));
create policy "presence: club members send" on realtime.messages
  for insert to authenticated
  with check (extension = 'presence' and public.can_use_presence_topic((select realtime.topic())));

-- Read states: your own (as before) plus those of people in channels you can see.
create policy "read states in visible channels" on public.chat_read_states
  for select to authenticated using (public.can_see_channel(channel_id));
alter publication supabase_realtime add table public.chat_read_states;

revoke execute on function
  public.touch_last_seen(),
  public.can_use_presence_topic(text)
from public, anon, authenticated;
grant execute on function
  public.touch_last_seen(),
  public.can_use_presence_topic(text)
to authenticated;
