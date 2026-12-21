-- Keep encrypted text and timed message bodies out of the chat list.
-- The same label is used for encrypted text in push and notification previews.

create or replace function public.message_preview(p_msg public.chat_messages)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    -- Self-destructing: the text doesn't stay in notifications or chat previews.
    when p_msg.expires_at is not null then '⏱ Self-destructing message'
    when (p_msg.body ~ '^ggenc1\.[A-Za-z0-9_-]+\.\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$') then 'Encrypted text'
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

CREATE OR REPLACE FUNCTION public.chat_overview(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(jsonb_agg(row_to_json(x)::jsonb order by x.position, x.name), '[]')
  from (
    select c.id, c.slug, c.name, c.description, c.kind, c.position, c.is_archived,
           c.visibility, c.expires_at, c.created_by, c.photo_path,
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

-- Exclude envelopes before the 50-result limit. Ordinary search remains subject to RLS.
create or replace function public.search_messages(p_club_id uuid, p_query text, p_channel_id uuid default null)
returns table (id uuid, channel_id uuid, sender_id uuid, body text, created_at timestamptz)
language sql
stable
security invoker
set search_path = ''
as $$
  select m.id, m.channel_id, m.sender_id, m.body, m.created_at
    from public.chat_messages m
   where length(btrim(coalesce(p_query, ''))) >= 2
     and m.club_id = p_club_id
     and (p_channel_id is null or m.channel_id = p_channel_id)
     and m.kind = 'user' and m.deleted_at is null
     and not (m.body ~ '^ggenc1\.[A-Za-z0-9_-]+\.\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$')
     and m.body ilike '%' || replace(replace(replace(btrim(p_query), '\', '\\'), '%', '\%'), '_', '\_') || '%'
   order by m.created_at desc
   limit 50;
$$;

revoke execute on function public.message_preview(public.chat_messages) from public, anon, authenticated;
revoke execute on function public.chat_overview(uuid) from public, anon;
grant execute on function public.chat_overview(uuid) to authenticated;
revoke all on function public.search_messages(uuid, text, uuid) from public, anon;
grant execute on function public.search_messages(uuid, text, uuid) to authenticated;
