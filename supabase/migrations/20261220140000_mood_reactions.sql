-- Top comments get emoji reactions (2026-12-20), not only likes: one reaction each, any emoji
-- (club emoji too). Existing likes become 👍. set_mood_like stays for older apps.

alter table public.mood_comment_likes add column emoji text not null default '👍'
  check (char_length(emoji) between 1 and 64);
grant select (emoji) on public.mood_comment_likes to authenticated;

-- My reaction on someone's mood comment; null takes it back.
create function public.set_mood_reaction(p_week_id uuid, p_author_id uuid, p_emoji text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_emoji text := nullif(btrim(coalesce(p_emoji, '')), '');
begin
  if not coalesce(public.can_access_week(p_week_id), false) or not exists (
       select 1 from public.weekly_moods
        where week_id = p_week_id and user_id = p_author_id
          and is_visible and nullif(btrim(comment), '') is not null) then
    raise exception 'Comment not found' using errcode = '42501';
  end if;
  if p_author_id = v_uid then
    raise exception 'You can''t react to your own comment' using errcode = 'P0001';
  end if;
  if v_emoji is not null and not coalesce(public.is_reaction_emoji(v_emoji), false) then
    raise exception 'Not an emoji' using errcode = 'P0001';
  end if;
  if v_emoji is null then
    delete from public.mood_comment_likes
     where week_id = p_week_id and author_id = p_author_id and user_id = v_uid;
    return;
  end if;
  insert into public.mood_comment_likes (week_id, author_id, user_id, emoji)
  values (p_week_id, p_author_id, v_uid, v_emoji)
  on conflict (week_id, author_id, user_id) do update set emoji = excluded.emoji;
end;
$$;

revoke execute on function public.set_mood_reaction(uuid, uuid, text) from public, anon;
grant execute on function public.set_mood_reaction(uuid, uuid, text) to authenticated;
