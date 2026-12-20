-- Photo reactions in "Latest activity" (2026-12-20): "Tomas reacted 😂 to Linas's photo".
-- One line per person per photo: changing the reaction moves it to the top with the new emoji,
-- taking it back removes the line. Reacting to your own photo isn't shown.

alter table public.club_activity add column emoji text check (char_length(emoji) <= 64);
alter table public.club_activity drop constraint club_activity_kind_check;
alter table public.club_activity add constraint club_activity_kind_check
  check (kind in ('photo_changed', 'photo_comment', 'mood', 'photo_reaction'));
grant select (emoji) on public.club_activity to authenticated;

create function public.activity_photo_reaction()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record := case when tg_op = 'DELETE' then old else new end;
begin
  delete from public.club_activity
   where kind = 'photo_reaction' and actor_id = r.user_id and target_id = r.owner_id;
  if tg_op = 'DELETE' or new.user_id = new.owner_id then
    return null;
  end if;
  insert into public.club_activity (club_id, actor_id, kind, target_id, emoji)
  select a.club_id, new.user_id, 'photo_reaction', new.owner_id, new.emoji
    from public.club_members a
    join public.club_members b on b.club_id = a.club_id and b.user_id = new.owner_id and b.status = 'active'
   where a.user_id = new.user_id and a.status = 'active';
  return null;
end;
$$;

create trigger profile_photo_reactions_activity
  after insert or update of emoji or delete on public.profile_photo_reactions
  for each row execute function public.activity_photo_reaction();

revoke execute on function public.activity_photo_reaction() from public, anon, authenticated;
