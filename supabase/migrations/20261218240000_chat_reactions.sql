-- Emoji reactions on chat messages (2026-12-18).
-- One reaction per person per message; picking another emoji replaces it. Removing sets
-- emoji to null instead of deleting the row, so every change is an INSERT/UPDATE that
-- Realtime can filter by channel (DELETE events can't be filtered).
-- The author gets a notification (category "reaction") the first time each person
-- reacts to one of their messages; changing or re-adding the emoji doesn't notify again.

create table public.chat_reactions (
  message_id  uuid not null references public.chat_messages (id) on delete cascade,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  channel_id  uuid not null references public.chat_channels (id) on delete cascade,
  club_id     uuid not null references public.clubs (id) on delete cascade,
  emoji       text check (emoji is null or char_length(emoji) between 1 and 32),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (message_id, user_id)
);
create index chat_reactions_channel_idx on public.chat_reactions (channel_id);
create index chat_reactions_user_idx on public.chat_reactions (user_id);
create index chat_reactions_club_idx on public.chat_reactions (club_id);
create trigger chat_reactions_updated_at before update on public.chat_reactions
  for each row execute function public.set_updated_at();

alter table public.chat_reactions enable row level security;
create policy "members read reactions" on public.chat_reactions
  for select to authenticated using (public.is_club_member(club_id));
-- No insert/update/delete policies: writes go through set_reaction.

grant select on public.chat_reactions to authenticated;

-- -----------------------------------------------------------------------------
-- Notification category "reaction"
-- -----------------------------------------------------------------------------
alter table public.notifications drop constraint notifications_category_check;
alter table public.notifications add constraint notifications_category_check check (category in (
  'availability_open', 'availability_reminder', 'organizer_assigned',
  'organizer_summary', 'organizer_replacement', 'event_created', 'event_updated',
  'event_cancelled', 'event_reminder', 'monthly_table_reminder', 'chat_message',
  'announcement', 'poll', 'reaction'));
alter table public.notification_preferences drop constraint notification_preferences_category_check;
alter table public.notification_preferences add constraint notification_preferences_category_check check (category in (
  'availability_open', 'availability_reminder', 'organizer_assigned',
  'organizer_summary', 'organizer_replacement', 'event_created', 'event_updated',
  'event_cancelled', 'event_reminder', 'monthly_table_reminder', 'chat_message',
  'announcement', 'poll', 'reaction'));

-- -----------------------------------------------------------------------------
-- RPC: set (or clear, with null) the caller's reaction to a message
-- -----------------------------------------------------------------------------
create function public.set_reaction(p_message_id uuid, p_emoji text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_emoji   text := nullif(btrim(coalesce(p_emoji, '')), '');
  v_msg     public.chat_messages;
  v_channel public.chat_channels;
  v_muted   boolean;
begin
  select * into v_msg from public.chat_messages where id = p_message_id;
  if v_msg.id is null or not coalesce(public.is_club_member(v_msg.club_id), false) then
    raise exception 'Message not found' using errcode = 'P0001';
  end if;
  if v_msg.deleted_at is not null then
    raise exception 'This message was deleted' using errcode = 'P0001';
  end if;
  select * into v_channel from public.chat_channels where id = v_msg.channel_id;
  if v_channel.is_archived then
    raise exception 'This channel is archived' using errcode = 'P0001';
  end if;
  -- Emoji only: short, no letters, spaces or markup characters.
  if v_emoji is not null and (char_length(v_emoji) > 32 or v_emoji ~ '[[:space:]A-Za-z<>"''&]') then
    raise exception 'Not an emoji' using errcode = 'P0001';
  end if;

  insert into public.chat_reactions (message_id, user_id, channel_id, club_id, emoji)
  values (v_msg.id, v_uid, v_msg.channel_id, v_msg.club_id, v_emoji)
  on conflict (message_id, user_id) do update set emoji = excluded.emoji
    where public.chat_reactions.emoji is distinct from excluded.emoji;

  -- Tell the author (once per reacting person), unless they muted the channel.
  if v_emoji is not null and v_msg.kind = 'user' and v_msg.sender_id is not null
     and v_msg.sender_id <> v_uid then
    select muted into v_muted from public.chat_channel_members
     where channel_id = v_msg.channel_id and user_id = v_msg.sender_id;
    if not coalesce(v_muted, false) then
      perform public.enqueue_notifications(
        v_msg.club_id, array[v_msg.sender_id], 'reaction',
        coalesce(public.member_short_name(v_uid), 'Someone') || ' reacted ' || v_emoji,
        left(v_msg.body, 120),
        '/chat/' || v_channel.slug,
        'reaction:' || v_msg.id || ':' || v_uid);
    end if;
  end if;
end;
$$;

alter publication supabase_realtime add table public.chat_reactions;

-- -----------------------------------------------------------------------------
-- Function privileges
-- -----------------------------------------------------------------------------
revoke execute on function public.set_reaction(uuid, text) from public, anon, authenticated;
grant execute on function public.set_reaction(uuid, text) to authenticated;
