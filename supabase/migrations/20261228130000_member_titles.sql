-- Titles: fun badges that move between members, worked out nightly from the last 30 days.
-- One holder per title; ties stay with the current holder. Shown under the name on profiles
-- and on the Leaderboard. A change of holder adds a "took the title" line to Latest activity.

create table public.member_titles (
  club_id    uuid not null references public.clubs (id) on delete cascade,
  title      text not null check (char_length(title) <= 40),
  user_id    uuid not null references public.profiles (id) on delete cascade,
  emoji      text not null check (char_length(emoji) <= 16),
  name       text not null check (char_length(name) <= 40),
  detail     text not null check (char_length(detail) <= 120),
  value      numeric not null,
  since      timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (club_id, title)
);
create index member_titles_user_idx on public.member_titles (club_id, user_id);
create trigger member_titles_updated_at before update on public.member_titles
  for each row execute function public.set_updated_at();
alter table public.member_titles enable row level security;
create policy "club members read" on public.member_titles
  for select to authenticated using (public.is_club_member(club_id));
grant select on public.member_titles to authenticated;

alter table public.club_activity drop constraint club_activity_kind_check;
alter table public.club_activity add constraint club_activity_kind_check
  check (kind in ('photo_changed', 'photo_comment', 'mood', 'photo_reaction', 'organized',
                  'mood_comment', 'mood_reaction', 'title'));

-- Every title's best candidates: (title, user, value, detail). Higher value wins. Each rule has
-- a minimum so nobody gets a title for one message. Group chats only (never private chats).
create function public.title_candidates(p_club_id uuid, p_since timestamptz)
returns table (title text, user_id uuid, value numeric, detail text)
language sql
stable
security definer
set search_path = ''
as $$
  with
  tz as (select coalesce((select c.timezone from public.clubs c where c.id = p_club_id), 'Europe/Vilnius') as name),
  members as (
    select m.user_id from public.club_members m where m.club_id = p_club_id and m.status = 'active'
  ),
  msgs as (
    select m.*, (m.created_at at time zone (select name from tz)) as local
      from public.chat_messages m
      join public.chat_channels c on c.id = m.channel_id and c.kind <> 'direct'
     where m.club_id = p_club_id and m.kind = 'user' and m.deleted_at is null
       and m.created_at >= p_since and m.sender_id in (select user_id from members)
  ),
  gaps as (
    select m.sender_id, m.created_at,
           m.created_at - lag(m.created_at) over (partition by m.channel_id order by m.created_at) as channel_gap,
           m.created_at - lag(m.created_at) over (partition by m.channel_id, m.sender_id order by m.created_at) as own_gap
      from public.chat_messages m
      join public.chat_channels c on c.id = m.channel_id and c.kind <> 'direct'
     where m.club_id = p_club_id and m.kind = 'user' and m.deleted_at is null
       and m.created_at >= p_since - interval '2 days'
  ),
  reacts as (
    select r.user_id, r.emoji from public.chat_reactions r
     where r.club_id = p_club_id and r.created_at >= p_since
    union all
    select r.user_id, r.emoji from public.profile_photo_reactions r
     where r.created_at >= p_since and r.owner_id in (select user_id from members)
    union all
    select l.user_id, l.emoji from public.mood_comment_likes l
      join public.weeks w on w.id = l.week_id and w.club_id = p_club_id
     where l.created_at >= p_since and l.emoji is not null
  ),
  used as (
    select m.sender_id as user_id,
           (regexp_matches(m.body, '(:[a-z0-9_]+:|[\U0001F300-\U0001F3FA\U0001F400-\U0001FAFF\u2600-\u27BF])', 'g'))[1] as e
      from msgs m where m.body ~ '[:\U0001F300-\U0001FAFF\u2600-\u27BF]'
    union all
    select r.user_id, r.emoji from reacts r
  ),
  bets as (
    select b.*, g.created_by as setter from public.chat_gamble_bets b
      join public.chat_gambles g on g.message_id = b.message_id
     where b.club_id = p_club_id and b.created_at >= p_since
  ),
  moods as (
    select wm.user_id, wm.score from public.weekly_moods wm
      join public.weeks w on w.id = wm.week_id and w.club_id = p_club_id
     where wm.updated_at >= p_since
  ),
  outs as (
    select o.* from public.out_statuses o where o.club_id = p_club_id and o.created_at >= p_since
  ),
  c as (
    -- How they chat
    select 'night_owl' as title, sender_id as user_id, count(*)::numeric as value,
           count(*) || ' messages between midnight and 5:00' as detail
      from msgs where extract(hour from local) < 5 group by sender_id having count(*) >= 10
    union all
    select 'early_bird', sender_id, count(*), count(*) || ' messages before 8:00'
      from msgs where extract(hour from local) between 5 and 7 group by sender_id having count(*) >= 10
    union all
    select 'novelist', sender_id, round(avg(char_length(body))), round(avg(char_length(body))) || ' characters per message'
      from msgs where btrim(body) <> '' and photos = '[]'::jsonb group by sender_id having count(*) >= 20
    union all
    select 'speed_typer', sender_id, count(*), count(*) || ' messages within 10 seconds of their last'
      from gaps where created_at >= p_since and own_gap <= interval '10 seconds'
       and sender_id in (select user_id from members)
     group by sender_id having count(*) >= 20
    union all
    select 'podcaster', sender_id, count(*), count(*) || ' voice messages'
      from msgs where photos @> '[{"kind":"audio"}]' group by sender_id having count(*) >= 3
    union all
    select 'paparazzi', sender_id, sum(jsonb_array_length(photos)), sum(jsonb_array_length(photos)) || ' photos and videos'
      from msgs where photos <> '[]'::jsonb and not photos @> '[{"kind":"audio"}]'
     group by sender_id having sum(jsonb_array_length(photos)) >= 5
    union all
    select 'ghost', mb.user_id, rd.chats - coalesce(w.n, 0) * 100,
           'Opened ' || rd.chats || case when rd.chats = 1 then ' chat' else ' chats' end
             || ', wrote ' || coalesce(w.n, 0) || case when coalesce(w.n, 0) = 1 then ' message' else ' messages' end
      from members mb
      join (select r.user_id, count(*) as chats from public.chat_read_states r
              join public.chat_channels ch on ch.id = r.channel_id and ch.club_id = p_club_id and ch.kind <> 'direct'
             where r.last_read_at >= p_since group by r.user_id) rd on rd.user_id = mb.user_id
      left join (select sender_id, count(*) as n from msgs group by sender_id) w on w.sender_id = mb.user_id
     where coalesce(w.n, 0) <= 3
    union all
    select 'starter', sender_id, count(*), count(*) || ' conversations started after a quiet hour'
      from gaps where created_at >= p_since and channel_gap >= interval '1 hour'
       and sender_id in (select user_id from members)
     group by sender_id having count(*) >= 5
    union all
    select 'necromancer', sender_id, count(*), count(*) || ' chats brought back after a silent day'
      from gaps where created_at >= p_since and channel_gap >= interval '24 hours'
       and sender_id in (select user_id from members)
     group by sender_id having count(*) >= 2
    union all
    select 'reply_guy', sender_id, count(*), count(*) || ' replies'
      from msgs where reply_to is not null group by sender_id having count(*) >= 10
    -- Emojis and reactions
    union all
    select 'laugh_track', r.user_id, count(*), count(*) || ' 😂 reactions'
      from reacts r where r.emoji = '😂' group by r.user_id having count(*) >= 10
    union all
    select 'hype_machine', r.user_id, count(*), count(*) || ' reactions given'
      from reacts r group by r.user_id having count(*) >= 20
    union all
    select 'emoji_artist', e.created_by, count(*), count(*) || case when count(*) = 1 then ' club emoji uploaded' else ' club emojis uploaded' end
      from public.club_emoji e where e.club_id = p_club_id and e.created_by in (select user_id from members)
     group by e.created_by having count(*) >= 1
    union all
    select 'custom_fan', u.user_id,
           round(100.0 * count(*) filter (where u.e ~ '^:') / count(*)),
           round(100.0 * count(*) filter (where u.e ~ '^:') / count(*)) || '% of their emojis are club emojis'
      from used u group by u.user_id having count(*) filter (where u.e ~ '^:') >= 10
    union all
    select 'dead_inside', u.user_id, count(*), count(*) || ' 💀😐🙃 used'
      from used u where u.e in ('💀', '😐', '🙃', '🫠', '😑') group by u.user_id having count(*) >= 5
    union all
    select 'thumbs_boomer', u.user_id, count(*), count(*) || ' thumbs up'
      from used u where u.e = '👍' group by u.user_id having count(*) >= 10
    -- Club life
    union all
    select 'iron_attendee', k.user_id, count(*), count(*) || ' meets attended'
      from public.event_checkins k
      join public.events ev on ev.id = k.event_id and ev.club_id = p_club_id and ev.status = 'scheduled'
     where ev.starts_at >= p_since and k.user_id in (select user_id from members)
     group by k.user_id having count(*) >= 2
    union all
    select 'ringmaster', ev.organizer_id, count(*), count(*) || case when count(*) = 1 then ' meet organized' else ' meets organized' end
      from public.events ev
     where ev.club_id = p_club_id and ev.status = 'scheduled' and ev.starts_at between p_since and now()
       and ev.organizer_id in (select user_id from members)
     group by ev.organizer_id having count(*) >= 1
    union all
    select 'volunteer', v.user_id, count(*), count(*) || case when count(*) = 1 then ' offer to organize' else ' offers to organize' end
      from public.organizer_volunteers v
     where v.club_id = p_club_id and v.created_at >= p_since and v.user_id in (select user_id from members)
     group by v.user_id having count(*) >= 1
    union all
    select 'pollster', p.created_by, count(*), count(*) || ' polls started'
      from public.polls p
     where p.club_id = p_club_id and p.created_at >= p_since and p.created_by in (select user_id from members)
     group by p.created_by having count(*) >= 2
    union all
    select 'explorer', sender_id, count(*), count(*) || ' locations shared'
      from msgs where location is not null group by sender_id having count(*) >= 3
    union all
    select 'phone_friend', k.started_by, count(*), count(*) || ' calls started'
      from public.calls k
     where k.club_id = p_club_id and k.created_at >= p_since and k.started_by in (select user_id from members)
     group by k.started_by having count(*) >= 2
    -- Fun stuff
    union all
    select 'party_animal', o.user_id, round(avg(o.tipsy)), 'Average drunk-o-meter ' || round(avg(o.tipsy)) || '%'
      from outs o where o.tipsy is not null and o.user_id in (select user_id from members)
     group by o.user_id having count(*) >= 2
    union all
    select 'hype_beast', o.user_id, round(avg(o.hype)), 'Average hype meter ' || round(avg(o.hype)) || '%'
      from outs o where o.hype is not null and o.user_id in (select user_id from members)
     group by o.user_id having count(*) >= 2
    union all
    select 'high_roller', b.user_id, sum(b.stake), sum(b.stake) || ' points bet on gambles'
      from bets b where b.user_id in (select user_id from members)
     group by b.user_id having sum(b.stake) >= 10
    union all
    select 'lucky', b.user_id, round(100.0 * avg(b.won::int)),
           round(100.0 * avg(b.won::int)) || '% of ' || count(*) || ' gamble bets won'
      from bets b where b.user_id in (select user_id from members)
     group by b.user_id having count(*) >= 5
    union all
    select 'trickster', b.setter, count(*), count(*) || ' people fooled by their gambles'
      from bets b where not b.won and b.setter in (select user_id from members)
     group by b.setter having count(*) >= 3
    union all
    select 'editor', l.user_id, count(*), count(*) || ' messages of others edited'
      from public.points_ledger l
     where l.club_id = p_club_id and l.kind = 'edit' and l.created_at >= p_since
       and l.user_id in (select user_id from members)
     group by l.user_id having count(*) >= 2
    union all
    select 'name_giver', l.user_id, count(*), count(*) || ' nicknames changed'
      from public.points_ledger l
     where l.club_id = p_club_id and l.kind = 'nickname' and l.created_at >= p_since
       and l.user_id in (select user_id from members)
     group by l.user_id having count(*) >= 2
    union all
    select 'santa', sender_id, count(*), count(*) || ' surprises sent'
      from msgs where gift or view_once group by sender_id having count(*) >= 3
    union all
    select 'sunshine', mo.user_id, round(avg(mo.score), 1), 'Average mood ' || round(avg(mo.score), 1) || ' / 5'
      from moods mo where mo.user_id in (select user_id from members)
     group by mo.user_id having count(*) >= 2 and avg(mo.score) >= 3.5
    union all
    select 'storm_cloud', mo.user_id, -round(avg(mo.score), 1), 'Average mood ' || round(avg(mo.score), 1) || ' / 5'
      from moods mo where mo.user_id in (select user_id from members)
     group by mo.user_id having count(*) >= 2 and avg(mo.score) < 3
  )
  select c.title, c.user_id, c.value, c.detail from c where c.user_id is not null;
$$;

-- Every title: emoji, name and how to get it (also shown on the Leaderboard).
create function public.title_catalog()
returns table (title text, emoji text, name text, how text)
language sql
immutable
set search_path = ''
as $$
  values
    ('night_owl', '🦉', 'Night Owl', 'Most messages between midnight and 5:00 (at least 10)'),
    ('early_bird', '🐓', 'Early Bird', 'Most messages before 8:00 (at least 10)'),
    ('novelist', '📜', 'Novelist', 'Longest messages on average (at least 20 messages)'),
    ('speed_typer', '⚡', 'Speed Typer', 'Most messages sent within 10 seconds of their last (at least 20)'),
    ('podcaster', '🎙️', 'Podcaster', 'Most voice messages (at least 3)'),
    ('paparazzi', '📸', 'Paparazzi', 'Most photos and videos shared (at least 5)'),
    ('ghost', '👻', 'Ghost', 'Opens the chats but writes 3 messages or fewer'),
    ('starter', '💬', 'Conversation Starter', 'Most often first to write after a quiet hour (at least 5)'),
    ('necromancer', '🪃', 'Necromancer', 'Brings chats back after a silent day (at least 2)'),
    ('reply_guy', '↩️', 'Reply Guy', 'Most replies to messages (at least 10)'),
    ('laugh_track', '😂', 'Laugh Track', 'Most 😂 reactions (at least 10)'),
    ('hype_machine', '❤️', 'Hype Machine', 'Most reactions given (at least 20)'),
    ('emoji_artist', '🎨', 'Emoji Artist', 'Uploaded the most club emojis'),
    ('custom_fan', '🧩', 'Custom Fan', 'Biggest share of club emojis among their emojis (at least 10)'),
    ('dead_inside', '💀', 'Dead Inside', 'Most 💀 😐 🙃 🫠 😑 used (at least 5)'),
    ('thumbs_boomer', '👍', 'Thumbs Up Boomer', 'Most 👍 used (at least 10)'),
    ('iron_attendee', '🏆', 'Iron Attendee', 'Most meets attended (at least 2)'),
    ('ringmaster', '🎪', 'Ringmaster', 'Most meets organized'),
    ('volunteer', '🙋', 'Volunteer', 'Most offers to organize'),
    ('pollster', '🗳️', 'Pollster', 'Most polls started (at least 2)'),
    ('explorer', '📍', 'Explorer', 'Most locations shared (at least 3)'),
    ('phone_friend', '📞', 'Phone Friend', 'Most calls started (at least 2)'),
    ('party_animal', '🍺', 'Party Animal', 'Highest average drunk-o-meter (at least 2 stories)'),
    ('hype_beast', '🔥', 'Hype Beast', 'Highest average hype meter (at least 2 stories)'),
    ('high_roller', '🎲', 'High Roller', 'Most points bet on gambles (at least 10)'),
    ('lucky', '🍀', 'Lucky', 'Best gamble win rate (at least 5 bets)'),
    ('trickster', '🃏', 'Trickster', 'Fooled the most people with their gambles (at least 3)'),
    ('editor', '✏️', 'Editor-in-Chief', 'Edited the most messages of others (at least 2)'),
    ('name_giver', '🏷️', 'Name Giver', 'Changed the most nicknames (at least 2)'),
    ('santa', '🎁', 'Santa', 'Sent the most surprises (at least 3)'),
    ('sunshine', '😊', 'Sunshine', 'Happiest average mood (at least 2 moods, 3.5 or more)'),
    ('storm_cloud', '🌧️', 'Storm Cloud', 'Gloomiest average mood (at least 2 moods, under 3)');
$$;

-- Recompute a club's titles. p_announce: add "took the title" lines to Latest activity.
create function public.refresh_member_titles(p_club_id uuid, p_announce boolean default true)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cat     record;
  v_top     record;
  v_cur     public.member_titles;
  v_changes integer := 0;
begin
  create temp table if not exists pg_temp.title_cands (title text, user_id uuid, value numeric, detail text)
    on commit drop;
  truncate pg_temp.title_cands;
  insert into pg_temp.title_cands select * from public.title_candidates(p_club_id, now() - interval '30 days');

  for v_cat in select * from public.title_catalog() loop
    select * into v_cur from public.member_titles where club_id = p_club_id and title = v_cat.title;
    -- Best value; a tie keeps the current holder, otherwise the earliest-joined member wins.
    select t.user_id, t.value, t.detail into v_top
      from pg_temp.title_cands t
      left join public.club_members m on m.club_id = p_club_id and m.user_id = t.user_id
     where t.title = v_cat.title
     order by t.value desc, (t.user_id = v_cur.user_id) desc nulls last, m.created_at, t.user_id
     limit 1;
    if v_top.user_id is null then
      delete from public.member_titles where club_id = p_club_id and title = v_cat.title;
      continue;
    end if;
    if v_cur.user_id = v_top.user_id then
      update public.member_titles set value = v_top.value, detail = left(v_top.detail, 120)
       where club_id = p_club_id and title = v_cat.title
         and (value <> v_top.value or detail <> left(v_top.detail, 120));
      continue;
    end if;
    insert into public.member_titles (club_id, title, user_id, emoji, name, detail, value, since)
    values (p_club_id, v_cat.title, v_top.user_id, v_cat.emoji, v_cat.name, left(v_top.detail, 120), v_top.value, now())
    on conflict (club_id, title) do update
      set user_id = excluded.user_id, emoji = excluded.emoji, name = excluded.name,
          detail = excluded.detail, value = excluded.value, since = excluded.since;
    v_changes := v_changes + 1;
    if p_announce then
      insert into public.club_activity (club_id, actor_id, kind, target_id, emoji, detail)
      values (p_club_id, v_top.user_id, 'title', v_cur.user_id, v_cat.emoji, v_cat.name);
    end if;
  end loop;
  return v_changes;
end;
$$;

create function public.refresh_all_member_titles(p_announce boolean default true)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_club uuid;
  v_n    integer := 0;
begin
  for v_club in select id from public.clubs loop
    v_n := v_n + public.refresh_member_titles(v_club, p_announce);
  end loop;
  return v_n;
end;
$$;

revoke all on function public.title_candidates(uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.title_catalog() from public, anon;
grant execute on function public.title_catalog() to authenticated;
revoke all on function public.refresh_member_titles(uuid, boolean) from public, anon, authenticated;
revoke all on function public.refresh_all_member_titles(boolean) from public, anon, authenticated;

-- Nightly at 01:00 UTC (03:00 in Vilnius). Fill them once now, quietly (no activity flood).
select cron.schedule('ganggang-titles', '0 1 * * *', 'select public.refresh_all_member_titles()');
select public.refresh_all_member_titles(false);
