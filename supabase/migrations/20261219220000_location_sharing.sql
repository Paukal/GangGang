-- Location sharing (2026-12-19): send your current spot, or share it live for 15 min / 1 hour.
--
-- A location message carries `location` = {lat, lng, acc (metres), at (last update)}; live shares
-- also have `live_until`. Only the sender moves their pin, and only until `live_until`. The app
-- sends updates while it's open (phones don't let web apps track in the background).

alter table public.chat_messages
  add column location jsonb,
  add column live_until timestamptz;

alter table public.chat_messages add constraint chat_messages_location_check check (
  location is null or (
    jsonb_typeof(location) = 'object'
    and (location ->> 'lat')::numeric between -90 and 90
    and (location ->> 'lng')::numeric between -180 and 180
  )
);
alter table public.chat_messages add constraint chat_messages_live_check
  check (live_until is null or location is not null);

-- Finding someone's live shares quickly (one at a time per person).
create index chat_messages_live_idx on public.chat_messages (sender_id, live_until)
  where live_until is not null;

/** Validates and builds the stored location object. */
create function public.location_value(p_lat double precision, p_lng double precision, p_acc double precision)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180
     or (p_acc is not null and (p_acc < 0 or p_acc > 100000)) then
    raise exception 'That location doesn''t look right' using errcode = 'P0001';
  end if;
  return jsonb_build_object('lat', round(p_lat::numeric, 6), 'lng', round(p_lng::numeric, 6),
                            'acc', round(coalesce(p_acc, 0)::numeric), 'at', now());
end;
$$;

-- Send a location: p_live_minutes null = just this spot; 15 or 60 = live.
create function public.send_location(
  p_channel_id uuid,
  p_lat double precision,
  p_lng double precision,
  p_accuracy double precision default null,
  p_live_minutes int default null,
  p_client_id uuid default null,
  p_forwarded boolean default false
)
returns public.chat_messages
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_channel public.chat_channels;
  v_msg     public.chat_messages;
  v_loc     jsonb;
begin
  if p_client_id is not null then
    select * into v_msg from public.chat_messages where client_id = p_client_id;
    if v_msg.id is not null then
      if v_msg.sender_id is distinct from v_uid then
        raise exception 'Duplicate request' using errcode = '42501';
      end if;
      return v_msg;
    end if;
  end if;

  select * into v_channel from public.chat_channels where id = p_channel_id;
  if v_channel.id is null or not coalesce(public.can_see_channel(v_channel.id), false) then
    raise exception 'Channel not found' using errcode = '42501';
  end if;
  if v_channel.is_archived then
    raise exception 'This channel is archived' using errcode = 'P0001';
  end if;
  if v_channel.kind = 'announcements' and not public.is_club_admin(v_channel.club_id) then
    raise exception 'Only admins can post announcements' using errcode = '42501';
  end if;
  if p_live_minutes is not null and p_live_minutes not in (15, 60) then
    raise exception 'Live location is shared for 15 minutes or 1 hour' using errcode = 'P0001';
  end if;
  v_loc := public.location_value(p_lat, p_lng, p_accuracy);

  -- One live share at a time: starting a new one ends the others.
  if p_live_minutes is not null then
    update public.chat_messages set live_until = now()
     where sender_id = v_uid and live_until > now();
  end if;

  insert into public.chat_messages (channel_id, club_id, sender_id, body, client_id, location, live_until, forwarded)
  values (p_channel_id, v_channel.club_id, v_uid, '', p_client_id, v_loc,
          case when p_live_minutes is not null then now() + make_interval(mins => p_live_minutes) end,
          coalesce(p_forwarded, false))
  returning * into v_msg;

  insert into public.chat_read_states (channel_id, user_id, last_read_at)
  values (p_channel_id, v_uid, v_msg.created_at)
  on conflict (channel_id, user_id) do update
    set last_read_at = greatest(public.chat_read_states.last_read_at, excluded.last_read_at),
        marked_unread = false;

  if v_channel.kind = 'announcements' then
    perform public.enqueue_notifications(
      v_channel.club_id,
      array(select u from unnest(public.active_member_ids(v_channel.club_id)) as u where u <> v_uid),
      'announcement',
      'Announcement from ' || coalesce(public.member_short_name(v_uid), 'An admin'),
      public.message_preview(v_msg), '/chat/' || v_channel.slug, 'announcement:' || v_msg.id);
  end if;
  return v_msg;
end;
$$;

-- Move the pin of your own live share (while it's live).
create function public.update_live_location(
  p_message_id uuid,
  p_lat double precision,
  p_lng double precision,
  p_accuracy double precision default null
)
returns public.chat_messages
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_msg public.chat_messages;
begin
  update public.chat_messages
     set location = public.location_value(p_lat, p_lng, p_accuracy)
   where id = p_message_id and sender_id = (select auth.uid()) and live_until > now()
         and deleted_at is null
  returning * into v_msg;
  if v_msg.id is null then
    raise exception 'This live location has ended' using errcode = 'P0001';
  end if;
  return v_msg;
end;
$$;

-- Stop sharing early.
create function public.stop_live_location(p_message_id uuid)
returns public.chat_messages
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_msg public.chat_messages;
begin
  update public.chat_messages set live_until = least(live_until, now())
   where id = p_message_id and sender_id = (select auth.uid()) and live_until is not null
  returning * into v_msg;
  if v_msg.id is null then
    raise exception 'Live location not found' using errcode = 'P0001';
  end if;
  return v_msg;
end;
$$;

-- Previews and pushes.
create or replace function public.message_preview(p_msg public.chat_messages)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_msg.location is not null and p_msg.live_until is not null then '📍 Live location'
    when p_msg.location is not null then '📍 Location'
    when p_msg.photos @> '[{"kind":"audio"}]' then '🎤 Voice message'
    when p_msg.photos @> '[{"kind":"video"}]' and btrim(p_msg.body) = '' then '🎥 Video'
    when p_msg.photos @> '[{"kind":"video"}]' then '🎥 ' || p_msg.body
    when jsonb_array_length(p_msg.photos) > 0 and btrim(p_msg.body) = '' then
      case when jsonb_array_length(p_msg.photos) > 1 then '📷 2 photos' else '📷 Photo' end
    when jsonb_array_length(p_msg.photos) > 0 then '📷 ' || p_msg.body
    else p_msg.body
  end;
$$;

create or replace function public.chat_overview(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(jsonb_agg(row_to_json(x)::jsonb order by x.position, x.name), '[]')
  from (
    select c.id, c.slug, c.name, c.description, c.kind, c.position, c.is_archived,
           c.visibility, c.expires_at, c.created_by,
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
           (select jsonb_build_object('body', left(m.body, 140), 'kind', m.kind, 'created_at', m.created_at,
                                      'deleted', m.deleted_at is not null, 'sender_id', m.sender_id,
                                      'media', case when m.location is not null then 'location'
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
$function$
;

revoke execute on function public.location_value(double precision, double precision, double precision) from public, anon, authenticated;
revoke execute on function public.send_location(uuid, double precision, double precision, double precision, int, uuid, boolean) from public, anon;
grant execute on function public.send_location(uuid, double precision, double precision, double precision, int, uuid, boolean) to authenticated;
revoke execute on function public.update_live_location(uuid, double precision, double precision, double precision) from public, anon;
grant execute on function public.update_live_location(uuid, double precision, double precision, double precision) to authenticated;
revoke execute on function public.stop_live_location(uuid) from public, anon;
grant execute on function public.stop_live_location(uuid) to authenticated;
revoke execute on function public.message_preview(public.chat_messages) from public, anon, authenticated;
revoke execute on function public.chat_overview(uuid) from public, anon;
grant execute on function public.chat_overview(uuid) to authenticated;
