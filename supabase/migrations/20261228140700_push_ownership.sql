-- Bind each push to its recipient, including notifications without a preview.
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
      'id', d.id, 'user_id', d.user_id, 'title', d.title, 'body', d.body, 'url', d.url, 'collapse_key', d.collapse_key,
      'badge', public.badge_count(d.user_id),
      'group_count', d.group_count, 'group_label', d.group_label,
      -- Swiping the notification away on the phone marks it read in the app.
      -- Reaching the phone: its service worker reports back quietly ("phone connected").
      'reach', public.new_push_action(d.user_id, 'reach', d.id),
      'dismiss', case when d.collapse_key in ('test', 'call', 'checkin') then null
                      else public.new_push_action(d.user_id, 'dismiss', d.id) end,
      'actions', public.push_actions_for(d),
      'subscriptions', (select coalesce(jsonb_agg(jsonb_build_object(
                           'preview', chat_private.issue_preview(d, s.id),
                           'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)), '[]')
                        from public.push_subscriptions s where s.user_id = d.user_id
                          -- Check-ins: never to iPhones (Safari always shows a banner).
                          and (d.collapse_key is distinct from 'checkin'
                               or s.endpoint not like 'https://web.push.apple.com/%')))
      order by (d.collapse_key like 'chat:%' or d.collapse_key = 'call') desc, d.created_at)
    from public.notification_deliveries d where d.id = any (v_ids)), '[]');
end;
$function$;
