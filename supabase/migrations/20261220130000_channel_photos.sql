-- Channel photos (2026-12-20): a channel can have a picture, like a profile photo. Shown in
-- the Chat tab and the channel header; a long press opens it full screen.
-- Any active member who can see the channel can set it (not on private 1-to-1 chats, which
-- show the other person). Files live in the uploader's own avatars folder, which fellow members can read.

alter table public.chat_channels add column photo_path text check (char_length(photo_path) <= 300);
grant select (photo_path) on public.chat_channels to authenticated;

create function public.set_channel_photo(p_channel_id uuid, p_path text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_ch  public.chat_channels;
begin
  select * into v_ch from public.chat_channels where id = p_channel_id;
  -- Anyone in the club who can see the channel; never private 1-to-1 chats.
  if v_ch.id is null or not coalesce(public.can_see_channel(p_channel_id), false)
     or not exists (select 1 from public.club_members m
                    where m.club_id = v_ch.club_id and m.user_id = v_uid and m.status = 'active') then
    raise exception 'Channel not found' using errcode = '42501';
  end if;
  if v_ch.kind = 'direct' then
    raise exception 'Private chats show the other person''s photo' using errcode = 'P0001';
  end if;
  if p_path is not null and (
       split_part(p_path, '/', 1) <> v_uid::text
       or not exists (select 1 from storage.objects o where o.bucket_id = 'avatars' and o.name = p_path))
  then
    raise exception 'Upload the photo first' using errcode = 'P0001';
  end if;
  update public.chat_channels set photo_path = p_path where id = v_ch.id;
end;
$$;

-- The Chat tab list shows the photo too.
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
$function$;

revoke execute on function public.set_channel_photo(uuid, text) from public, anon;
grant execute on function public.set_channel_photo(uuid, text) to authenticated;
