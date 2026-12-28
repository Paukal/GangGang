-- Drop late chat notifications at dispatch and tell the provider how long
-- it can queue each remaining delivery. The optional deadline is absolute so
-- the Edge Function can also account for time spent waiting on the batch.
create or replace function public.claim_push_deliveries(p_secret text, p_limit integer default 100)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  d public.notification_deliveries;
  v_subs jsonb;
  v_message uuid;
  v_deadline timestamptz;
  v_allowed boolean;
  v_limit integer := least(greatest(coalesce(p_limit,100),1),500);
  v_result jsonb := '[]';
begin
  perform public.check_dispatch_secret(p_secret);
  for d in
    select * from public.notification_deliveries
     where status in ('pending','sending') and next_attempt_at <= now()
     order by (collapse_key like 'chat:%' or collapse_key = 'call') desc nulls last, created_at, id
     for update skip locked
  loop
    -- A normal chat delivery references the message directly. Replies,
    -- mentions, announcements and reactions use an inbox notification instead.
    v_message := d.chat_message_id;
    if v_message is null and d.notification_id is not null and d.collapse_key like 'chat:%' then
      select split_part(n.dedupe_key, ':', 2)::uuid into v_message
      from public.notifications n
      where n.id = d.notification_id and n.user_id = d.user_id and n.club_id = d.club_id
        and n.category in ('mention','announcement','reaction')
        and split_part(n.dedupe_key, ':', 1) in ('mention','reply','announcement','reaction')
        and pg_input_is_valid(split_part(n.dedupe_key, ':', 2), 'uuid');
    end if;

    -- Recheck the picked audience on every attempt. Message timers, chat
    -- expiry and direct retention apply even before physical cleanup runs.
    v_deadline := null;
    v_allowed := exists (select 1 from public.club_members m where m.club_id=d.club_id
                          and m.user_id=d.user_id and m.status in ('active','paused'));
    if v_allowed and (d.collapse_key like 'chat:%' or v_message is not null) then
      select least(c.expires_at, m.expires_at,
                   case when c.kind='direct' then m.created_at + interval '24 hours' end)
        into v_deadline
      from public.chat_channels c
      left join public.chat_messages m on m.id=v_message and m.channel_id=c.id
      where c.club_id=d.club_id
        and (coalesce(d.collapse_key,'') not like 'chat:%'
             or 'chat:' || replace(c.id::text,'-','')=d.collapse_key)
        and (v_message is null or (m.id is not null and m.deleted_at is null))
        and exists (select 1 from chat_private.recipients(c.id) r where r.user_id=d.user_id);
      v_allowed := found and (v_deadline is null or v_deadline > clock_timestamp());
    end if;
    if not v_allowed then
      update public.notification_deliveries set status='skipped',last_error='recipient access changed' where id=d.id;
      continue;
    end if;
    -- The hold window gives the app time to read the message before its
    -- push becomes due. Recheck when claiming or retrying any remaining devices.
    if d.chat_message_id is not null and exists (
      select 1 from public.chat_messages m
       where m.id=d.chat_message_id
         and (public.is_viewing_chat(m.channel_id,d.user_id)
           or exists (select 1 from public.chat_read_states rs
                       where rs.channel_id=m.channel_id and rs.user_id=d.user_id
                         and rs.last_read_at >= m.created_at))
    ) then
      update public.notification_deliveries set
        status=case
          when exists (select 1 from chat_private.push_targets t where t.delivery_id=d.id and t.outcome='failed') then 'failed'
          when sent_at is null then 'skipped' else 'sent' end,
        last_error=coalesce(last_error,'read in the app') where id=d.id;
      continue;
    end if;
    if d.attempts >= 5 then
      update public.notification_deliveries set status='failed',last_error='dispatch lease expired' where id=d.id;
      continue;
    end if;

    -- A pre-migration lease has no snapshot. Adopt its current devices once.
    if not exists (select 1 from chat_private.push_targets t where t.delivery_id=d.id) then
      insert into chat_private.push_targets(delivery_id, subscription_id, subscription_stamp)
        select d.id,s.id,chat_private.subscription_stamp(s)
        from public.push_subscriptions s where s.user_id=d.user_id
          and (d.collapse_key is distinct from 'checkin' or s.endpoint not like 'https://web.push.apple.com/%')
          and (not exists (select 1 from chat_private.lock_tests lt where lt.delivery_id=d.id)
               or exists (select 1 from chat_private.lock_tests lt where lt.delivery_id=d.id
                            and lt.subscription_id=s.id and lt.subscription_stamp=chat_private.subscription_stamp(s)));
    end if;
    select jsonb_agg(jsonb_build_object(
        'preview', chat_private.issue_preview(d,s.id),
        'endpoint',s.endpoint,'p256dh',s.p256dh,'auth',s.auth) order by s.id)
      into v_subs from chat_private.push_targets t
      join public.push_subscriptions s on s.id=t.subscription_id and s.user_id=d.user_id
        and chat_private.subscription_stamp(s)=t.subscription_stamp
      where t.delivery_id=d.id and t.outcome='pending';
    if v_subs is null then
      update public.notification_deliveries set status=case
          when exists (select 1 from chat_private.push_targets t where t.delivery_id=d.id and t.outcome='failed') then 'failed'
          when sent_at is null then 'skipped' else 'sent' end,
        last_error='no remaining subscriptions' where id=d.id;
      continue;
    end if;
    update public.notification_deliveries set status='sending', attempts=attempts+1,
      next_attempt_at=now()+interval '5 minutes' where id=d.id returning * into d;
    v_result := v_result || jsonb_build_object(
      'id',d.id,'attempt',d.attempts,'user_id',d.user_id,'title',d.title,'body',d.body,'url',d.url,'collapse_key',d.collapse_key,
      'chat_expires_at',v_deadline,
      'badge',public.badge_count(d.user_id),'group_count',d.group_count,'group_label',d.group_label,
      'reach',public.new_push_action(d.user_id,'reach',d.id),
      'dismiss',case when d.collapse_key in ('test','call','checkin') then null
                     else public.new_push_action(d.user_id,'dismiss',d.id) end,
      'actions',public.push_actions_for(d),'subscriptions',v_subs);
    -- Empty batches end the dispatch loop. Suppressed rows must not consume
    -- the batch limit while a later notification is ready for delivery.
    exit when jsonb_array_length(v_result) >= v_limit;
  end loop;
  return v_result;
end;
$$;
