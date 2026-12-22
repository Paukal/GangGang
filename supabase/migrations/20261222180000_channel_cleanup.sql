-- Channels:
-- * "Trips and activities" is removed (trip events now post in General) and deleted, with its files.
-- * Meet clears itself when a new organizer turn starts (chat_channels.clears_each_turn).
-- * Admins can clear the Announcements chat (clear_channel).
-- Cleared messages' photos, videos and voice files are queued for deletion from storage.

-- 1. Meet's flag -------------------------------------------------------------------------------------

alter table public.chat_channels add column clears_each_turn boolean not null default false;
update public.chat_channels set clears_each_turn = true where slug = 'weekly' and kind = 'public';
grant select (clears_each_turn) on public.chat_channels to authenticated;

-- 2. Trips and activities ------------------------------------------------------------------------


CREATE OR REPLACE FUNCTION public.ensure_default_channels(p_club_id uuid)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  insert into public.chat_channels (club_id, slug, name, description, kind, position, clears_each_turn) values
    (p_club_id, 'general', 'General', 'Anything and everything', 'public', 10, false),
    (p_club_id, 'weekly', 'Meet', 'Planning this week''s meet', 'public', 20, true),
    (p_club_id, 'announcements', 'Announcements', 'Club news from the admins', 'announcements', 50, false)
  on conflict (club_id, slug) do nothing;
$function$;

CREATE OR REPLACE FUNCTION public.event_channel_slug(p_category event_category)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select case p_category
    when 'weekly' then 'weekly'
    else 'general' end;
$function$;

CREATE OR REPLACE FUNCTION public.channel_is_protected(p_slug text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select p_slug in ('general', 'weekly', 'announcements');
$function$;


-- Its files, then the channel (messages, reactions and polls cascade).
insert into public.storage_cleanup (bucket, name)
select o.bucket_id, o.name
  from storage.objects o
  join public.chat_channels c on o.name like c.club_id || '/' || c.id || '/%'
 where o.bucket_id = 'chat-photos' and c.slug = 'trips' and c.kind = 'public'
on conflict do nothing;
delete from public.chat_channels where slug = 'trips' and kind = 'public';

-- 3. Clearing ------------------------------------------------------------------------------------

-- Deletes a channel's messages written before p_before and queues their files for deletion.
create function public.purge_channel_messages(p_channel_id uuid, p_before timestamptz)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  with gone as (
    delete from public.chat_messages m
     where m.channel_id = p_channel_id and m.created_at < p_before
    returning m.photos
  ), files as (
    insert into public.storage_cleanup (bucket, name)
    select 'chat-photos', p ->> 'path'
      from gone, jsonb_array_elements(case when jsonb_typeof(gone.photos) = 'array' then gone.photos
                                           else '[]'::jsonb end) p
     where p ->> 'path' is not null
    on conflict do nothing
    returning 1
  )
  select (select count(*) from gone)::int into v_count;
  return v_count;
end;
$$;

-- Once per organizer turn: channels that clear each turn lose what was written before it started.
create function public.run_turn_clears(p_club_id uuid, p_now timestamptz default now())
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tz      text;
  v_turn    public.organizer_assignments;
  v_start   timestamptz;
  v_channel uuid;
  v_total   integer := 0;
begin
  select c.timezone into v_tz from public.clubs c where c.id = p_club_id;
  v_turn := public.current_turn(p_club_id, (p_now at time zone v_tz)::date);
  if v_turn.id is null or not public.claim_job(p_club_id, 'channel_clear', v_turn.id::text) then
    return 0;
  end if;
  v_start := v_turn.starts_on::timestamp at time zone v_tz;
  for v_channel in
    select c.id from public.chat_channels c where c.club_id = p_club_id and c.clears_each_turn
  loop
    v_total := v_total + public.purge_channel_messages(v_channel, v_start);
  end loop;
  if v_total > 0 and exists (select 1 from public.storage_cleanup) then
    perform public.kick_push_dispatch();
  end if;
  return v_total;
end;
$$;

-- Turns that already started don't clear now; the first clear is at the next turn.
insert into public.scheduled_job_runs (club_id, job_key, period_key)
select a.club_id, 'channel_clear', a.id::text from public.organizer_assignments a
on conflict do nothing;

-- Admins: empty the Announcements chat.
create function public.clear_channel(p_channel_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_channel public.chat_channels;
  v_count   integer;
begin
  select * into v_channel from public.chat_channels where id = p_channel_id;
  if v_channel.id is null or not coalesce(public.is_club_admin(v_channel.club_id), false) then
    raise exception 'Only admins can clear this chat' using errcode = '42501';
  end if;
  if v_channel.kind <> 'announcements' then
    raise exception 'Only the Announcements chat can be cleared' using errcode = 'P0001';
  end if;
  v_count := public.purge_channel_messages(v_channel.id, now() + interval '1 second');
  if v_count > 0 and exists (select 1 from public.storage_cleanup) then
    perform public.kick_push_dispatch();
  end if;
  return v_count;
end;
$$;


CREATE OR REPLACE FUNCTION public.run_scheduled_jobs(p_now timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_club    uuid;
  v_results jsonb := '[]';
begin
  for v_club in select c.id from public.clubs c join public.club_settings s on s.club_id = c.id loop
    begin
      v_results := v_results || (public.run_club_jobs(v_club, p_now)
                                 || jsonb_build_object('events', public.run_event_jobs(v_club, p_now),
                                                       'reminders', public.run_reminder_jobs(v_club, p_now),
                                                       'missed', public.run_missed_messages(v_club, p_now),
                                                       'chat', public.run_chat_jobs(v_club, p_now),
                                                       'offers', public.run_organizer_offer_jobs(v_club, p_now),
                                                       'volunteers', public.run_volunteer_jobs(v_club, p_now),
                                                       'scores', public.run_score_jobs(v_club, p_now),
                                                       'cleared', public.run_turn_clears(v_club, p_now)));
    exception when others then
      -- One club's failure must not block the others; its claims roll back and retry next tick.
      v_results := v_results || jsonb_build_object('club_id', v_club, 'error', sqlerrm);
      raise warning 'run_scheduled_jobs(%) failed: %', v_club, sqlerrm;
    end;
  end loop;
  return v_results;
end;
$function$;

CREATE OR REPLACE FUNCTION public.chat_overview(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(jsonb_agg(row_to_json(x)::jsonb order by x.position, x.name), '[]')
  from (
    select c.id, c.slug, c.name, c.description, c.kind, c.position, c.is_archived,
           c.visibility, c.expires_at, c.created_by, c.photo_path, c.clears_each_turn,
           coalesce(cm.muted, false) as muted,
           coalesce(cm.is_member, false) as is_member,
           case when c.kind = 'direct' then
             (select o.user_id from public.chat_channel_members o
               where o.channel_id = c.id and o.is_member and o.user_id <> me.user_id limit 1)
           end as peer_id,
           (select count(*)::int from public.chat_messages m
             where m.channel_id = c.id and m.deleted_at is null
               and m.sender_id is distinct from (select auth.uid())
               and m.created_at > coalesce(rs.last_read_at, me.created_at))
             + case when coalesce(rs.marked_unread, false) and not exists (
                      select 1 from public.chat_messages m
                       where m.channel_id = c.id and m.deleted_at is null
                         and m.sender_id is distinct from (select auth.uid())
                         and m.created_at > coalesce(rs.last_read_at, me.created_at))
                    then 1 else 0 end as unread,
           (select jsonb_build_object('body', case
                                        when m.expires_at is not null or (m.body ~ '^ggenc1\.[A-Za-z0-9_-]+\.\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$')
                                          then public.message_preview(m)
                                        else left(m.body, 140) end,
                                      'kind', m.kind, 'created_at', m.created_at,
                                      'deleted', m.deleted_at is not null, 'sender_id', m.sender_id,
                                      'media', case when m.expires_at is not null then null
                                                    when m.location is not null then 'location'
                                                    when m.photos @> '[{"kind":"audio"}]' then 'audio'
                                                    when m.photos @> '[{"kind":"video"}]' then 'video'
                                                    when jsonb_array_length(m.photos) > 0 then 'photo' end,
                                      'sender_first_name', coalesce(nullif(btrim(p.nickname), ''), p.first_name),
                                      -- People who have read up to this message (not you, not its author).
                                      'seen_by', coalesce((
                                        select jsonb_agg(r.user_id order by r.last_read_at desc)
                                          from public.chat_read_states r
                                          join public.club_members rm
                                            on rm.club_id = c.club_id and rm.user_id = r.user_id
                                           and rm.status in ('active', 'paused')
                                         where r.channel_id = c.id and r.last_read_at >= m.created_at
                                           and r.user_id <> me.user_id
                                           and r.user_id is distinct from m.sender_id
                                           and (c.visibility = 'everyone' or exists (
                                                 select 1 from public.chat_channel_members x
                                                  where x.channel_id = c.id and x.user_id = r.user_id and x.is_member))
                                      ), '[]'::jsonb))
              from public.chat_messages m left join public.profiles p on p.id = m.sender_id
             where m.channel_id = c.id order by m.created_at desc limit 1) as last_message,
           -- Private chats: the latest reaction, so the list can say "Reacted 😂 to your message".
           case when c.kind = 'direct' then
             (select jsonb_build_object('emoji', r.emoji, 'user_id', r.user_id, 'at', r.updated_at,
                                        'on_mine', m.sender_id = me.user_id,
                                        'own_message', m.sender_id = r.user_id)
                from public.chat_reactions r
                join public.chat_messages m on m.id = r.message_id and m.deleted_at is null
               where r.channel_id = c.id and r.emoji is not null
               order by r.updated_at desc limit 1)
           end as last_reaction
    from public.chat_channels c
    join public.club_members me
      on me.club_id = c.club_id and me.user_id = (select auth.uid()) and me.status in ('active', 'paused')
    left join public.chat_channel_members cm on cm.channel_id = c.id and cm.user_id = me.user_id
    left join public.chat_read_states rs on rs.channel_id = c.id and rs.user_id = me.user_id
    where c.club_id = p_club_id and public.can_see_channel(c.id)
  ) x;
$function$;


-- 4. Privileges ------------------------------------------------------------------------------------

revoke execute on function public.purge_channel_messages(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.run_turn_clears(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.clear_channel(uuid) from public, anon;
grant execute on function public.clear_channel(uuid) to authenticated;
