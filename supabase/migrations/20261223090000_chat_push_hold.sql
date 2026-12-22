-- Chat pushes were skipped for anyone who had the chat open or read it in the last 30 seconds.
-- Locking the phone right after reading then meant the next message never notified at all.
-- Now those pushes wait 40 seconds and are sent unless the message has been read by then
-- (or the chat is still open). Every chat push is also dropped if it was read before sending.

CREATE OR REPLACE FUNCTION public.chat_enqueue_push()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_channel public.chat_channels;
  v_sender  text;
begin
  if new.kind <> 'user' then
    return new;
  end if;
  -- "I'm out" / "I'm free" posts: everyone already gets the spontaneous push.
  if coalesce(current_setting('gg.out_status', true), '') = 'on' then
    return new;
  end if;
  select * into v_channel from public.chat_channels where id = new.channel_id;
  if v_channel.kind = 'announcements' then
    return new;
  end if;
  v_sender := coalesce(public.member_short_name(new.sender_id), 'Someone');

  -- One notification per chat (same tag): with more unread it says how many, and shows
  -- who wrote the latest one.
  insert into public.notification_deliveries (club_id, user_id, chat_message_id, collapse_key, title, body, url,
                                              group_count, group_label, next_attempt_at)
  select new.club_id, r.user_id, new.id, 'chat:' || replace(new.channel_id::text, '-', ''),
         case
           when r.unread > 1 and v_channel.kind = 'direct' then
             v_sender || ' · ' || public.count_label(r.unread) || ' new messages'
           when r.unread > 1 then
             v_channel.name || ' · ' || public.count_label(r.unread) || ' new messages'
           when v_channel.kind = 'direct' then v_sender || ' wrote you'
           else v_sender || ' wrote in ' || v_channel.name
         end,
         -- Several unread: the last 5, one per line (the phone's down arrow shows them all).
         case when r.unread > 1 then left(
                coalesce(public.chat_unread_lines(new.channel_id, r.user_id, v_channel.kind = 'direct', new.id)
                         || E'\n', '')
                || case when v_channel.kind = 'direct' then left(public.message_preview(new), 120)
                        else v_sender || ': ' || left(public.message_preview(new), 120) end, 650)
              else left(public.message_preview(new), 200) end,
         '/chat/' || v_channel.slug,
         greatest(r.unread, 1)::int,
         case when v_channel.kind = 'direct' then v_sender else v_channel.name end,
         -- In the chat or just read it: wait, then send only if it's still unread (claim checks).
         case when r.hold then now() + interval '40 seconds' else now() end
  from (
    select m.user_id,
           (select count(*) from (
              select 1 from public.chat_messages x
               where x.channel_id = new.channel_id and x.kind = 'user' and x.deleted_at is null
                 and x.sender_id is distinct from m.user_id
                 and x.created_at > coalesce((select rs.last_read_at from public.chat_read_states rs
                                               where rs.channel_id = new.channel_id
                                                 and rs.user_id = m.user_id), '-infinity')
               limit 100) c) as unread,
           (public.is_viewing_chat(new.channel_id, m.user_id)
            or exists (select 1 from public.chat_read_states rs
                        where rs.channel_id = new.channel_id and rs.user_id = m.user_id
                          and rs.last_read_at >= now() - interval '30 seconds')) as hold
      from public.club_members m
     where m.club_id = new.club_id and m.status = 'active'
       and m.user_id = any (public.channel_audience(new.channel_id))
       and m.user_id is distinct from new.sender_id
       and not (m.user_id = any (new.mentions))
       -- Replied-to person: gets "X replied to you" from send_message instead.
       and m.user_id is distinct from (select rm.sender_id from public.chat_messages rm where rm.id = new.reply_to)
       and public.wants_push(m.user_id, 'chat_message')
       and not exists (select 1 from public.chat_channel_members cm
                       where cm.channel_id = new.channel_id and cm.user_id = m.user_id and cm.muted)
  ) r
  on conflict do nothing;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.claim_push_deliveries(p_secret text, p_limit integer DEFAULT 100)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_ids uuid[];
begin
  perform public.check_dispatch_secret(p_secret);
  -- Chat messages already read in the app (or the chat is open right now): no push.
  update public.notification_deliveries d
     set status = 'skipped', last_error = 'read in the app'
   where d.status in ('pending', 'sending') and d.next_attempt_at <= now()
     and d.chat_message_id is not null
     and exists (select 1 from public.chat_messages m
                  where m.id = d.chat_message_id
                    and (public.is_viewing_chat(m.channel_id, d.user_id)
                         or exists (select 1 from public.chat_read_states rs
                                     where rs.channel_id = m.channel_id and rs.user_id = d.user_id
                                       and rs.last_read_at >= m.created_at)));
  update public.notification_deliveries d
     set status = 'skipped', last_error = 'no subscriptions'
   where d.status in ('pending', 'sending') and d.next_attempt_at <= now()
     and not exists (select 1 from public.push_subscriptions s where s.user_id = d.user_id);
  select coalesce(array_agg(id), '{}') into v_ids from (
    select id from public.notification_deliveries
     where status in ('pending', 'sending') and next_attempt_at <= now()
     order by (collapse_key like 'chat:%' or collapse_key = 'call') desc, created_at
     limit least(greatest(coalesce(p_limit, 100), 1), 500)
     for update skip locked) x;
  update public.notification_deliveries
     set status = 'sending', attempts = attempts + 1, next_attempt_at = now() + interval '5 minutes'
   where id = any (v_ids);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', d.id, 'title', d.title, 'body', d.body, 'url', d.url, 'collapse_key', d.collapse_key,
      'badge', public.badge_count(d.user_id),
      'group_count', d.group_count, 'group_label', d.group_label,
      -- Swiping the notification away on the phone marks it read in the app.
      -- Reaching the phone: its service worker reports back quietly ("phone connected").
      'reach', public.new_push_action(d.user_id, 'reach', d.user_id),
      'dismiss', case when d.collapse_key in ('test', 'call', 'checkin') then null
                      else public.new_push_action(d.user_id, 'dismiss', d.id) end,
      'actions', public.push_actions_for(d),
      'subscriptions', (select coalesce(jsonb_agg(jsonb_build_object(
                           'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)), '[]')
                        from public.push_subscriptions s where s.user_id = d.user_id
                          -- Check-ins: never to iPhones (Safari always shows a banner).
                          and (d.collapse_key is distinct from 'checkin'
                               or s.endpoint not like 'https://web.push.apple.com/%')))
      order by (d.collapse_key like 'chat:%' or d.collapse_key = 'call') desc, d.created_at)
    from public.notification_deliveries d where d.id = any (v_ids)), '[]');
end;
$function$;

revoke execute on function public.claim_push_deliveries(text, integer) from public, anon, authenticated;
