-- Profile photos: likes become emoji reactions (2026-12-19).
-- One reaction per person per photo; picking another emoji replaces it. Existing likes
-- become 👍. set_photo_like is replaced by set_photo_reaction.

alter table public.profile_photo_likes rename to profile_photo_reactions;
alter index public.profile_photo_likes_user_idx rename to profile_photo_reactions_user_idx;
alter trigger profile_photo_likes_updated_at on public.profile_photo_reactions
  rename to profile_photo_reactions_updated_at;
alter policy "club members read photo likes" on public.profile_photo_reactions
  rename to "club members read photo reactions";
alter table public.profile_photo_reactions
  add column emoji text not null default '👍' check (char_length(emoji) between 1 and 32);
alter table public.profile_photo_reactions alter column emoji drop default;

drop function public.set_photo_like(uuid, boolean);

-- React to someone's current profile photo with an emoji (null or blank removes yours).
create function public.set_photo_reaction(p_owner_id uuid, p_emoji text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_emoji text := nullif(btrim(coalesce(p_emoji, '')), '');
  v_key   text;
  v_club  uuid;
begin
  v_club := public.shared_club_id(p_owner_id);
  v_key := public.profile_photo_key(p_owner_id);
  if v_club is null or v_key is null then
    raise exception 'Photo not found' using errcode = '42501';
  end if;
  if p_owner_id = v_uid then
    raise exception 'You can''t react to your own photo' using errcode = 'P0001';
  end if;
  if v_emoji is not null and (char_length(v_emoji) > 32 or v_emoji ~ '[[:space:]A-Za-z<>"''&]') then
    raise exception 'Not an emoji' using errcode = 'P0001';
  end if;
  if v_emoji is null then
    delete from public.profile_photo_reactions
     where owner_id = p_owner_id and photo_key = v_key and user_id = v_uid;
    return;
  end if;
  insert into public.profile_photo_reactions (owner_id, photo_key, user_id, emoji)
  values (p_owner_id, v_key, v_uid, v_emoji)
  on conflict (owner_id, photo_key, user_id) do update set emoji = excluded.emoji
    where public.profile_photo_reactions.emoji is distinct from excluded.emoji;
  -- Once per person per photo (same key as the old like notification, so no repeats).
  perform public.enqueue_notifications(
    v_club, array[p_owner_id], 'photo',
    coalesce(public.member_short_name(v_uid), 'Someone') || ' reacted ' || v_emoji || ' to your profile photo', '',
    '/profile', 'photo-like:' || md5(v_key) || ':' || v_uid);
end;
$$;

revoke execute on function public.set_photo_reaction(uuid, text) from public, anon, authenticated;
grant execute on function public.set_photo_reaction(uuid, text) to authenticated;
