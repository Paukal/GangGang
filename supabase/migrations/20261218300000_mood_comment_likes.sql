-- Likes on weekly mood comments; the most-liked comments show first as "Top comments".
-- One like per person per comment; you can't like your own. Likes are cleared when the
-- author changes the comment or hides their mood, so they never carry over to new text.

create table public.mood_comment_likes (
  week_id     uuid not null,
  author_id   uuid not null,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (week_id, author_id, user_id),
  foreign key (week_id, author_id) references public.weekly_moods (week_id, user_id) on delete cascade
);
create index mood_comment_likes_user_idx on public.mood_comment_likes (user_id);
create trigger mood_comment_likes_updated_at before update on public.mood_comment_likes
  for each row execute function public.set_updated_at();
alter table public.mood_comment_likes enable row level security;
grant select on public.mood_comment_likes to authenticated;
create policy "members read likes" on public.mood_comment_likes
  for select to authenticated using (public.can_access_week(week_id));

-- Like (true) or unlike (false) someone's mood comment.
create function public.set_mood_like(p_week_id uuid, p_author_id uuid, p_liked boolean)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if not coalesce(public.can_access_week(p_week_id), false) or not exists (
       select 1 from public.weekly_moods
        where week_id = p_week_id and user_id = p_author_id
          and is_visible and nullif(btrim(comment), '') is not null) then
    raise exception 'Comment not found' using errcode = '42501';
  end if;
  if p_author_id = v_uid then
    raise exception 'You can''t like your own comment' using errcode = 'P0001';
  end if;
  if coalesce(p_liked, false) then
    insert into public.mood_comment_likes (week_id, author_id, user_id)
    values (p_week_id, p_author_id, v_uid)
    on conflict do nothing;
  else
    delete from public.mood_comment_likes
     where week_id = p_week_id and author_id = p_author_id and user_id = v_uid;
  end if;
  return (select count(*)::int from public.mood_comment_likes
           where week_id = p_week_id and author_id = p_author_id);
end;
$$;

-- New comment text, or hidden mood: start over.
create function public.weekly_moods_reset_likes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.comment is distinct from old.comment or (old.is_visible and not new.is_visible) then
    delete from public.mood_comment_likes where week_id = new.week_id and author_id = new.user_id;
  end if;
  return new;
end;
$$;
create trigger weekly_moods_reset_likes after update on public.weekly_moods
  for each row execute function public.weekly_moods_reset_likes();

revoke execute on function
  public.set_mood_like(uuid, uuid, boolean),
  public.weekly_moods_reset_likes()
from public, anon, authenticated;
grant execute on function public.set_mood_like(uuid, uuid, boolean) to authenticated;
