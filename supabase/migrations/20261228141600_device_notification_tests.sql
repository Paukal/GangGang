-- Bind diagnostic tests to the browser subscription that requested them.
create table chat_private.lock_tests (
  delivery_id uuid primary key references public.notification_deliveries(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  subscription_id uuid not null,
  subscription_stamp bytea not null
);
alter table chat_private.lock_tests enable row level security;
revoke all on chat_private.lock_tests from public, anon, authenticated;

-- Do not retain ambiguous account-wide lock tests as a device health result.
drop function public.send_lock_test();
create function public.send_lock_test(p_endpoint text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_club uuid;
  v_sub public.push_subscriptions;
  v_id uuid;
begin
  select club_id into v_club from public.club_members
   where user_id=v_user and status in ('active','paused') order by created_at limit 1 for share;
  if v_club is null then raise exception 'Only club members can do this' using errcode='42501'; end if;
  select * into v_sub from public.push_subscriptions
   where user_id=v_user and endpoint=p_endpoint for share;
  if not found then
    raise exception 'Turn on notifications on this device first, then reload the app' using errcode='P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('lock test ' || v_user::text,0));
  if exists (select 1 from public.notification_deliveries where user_id=v_user
             and collapse_key='test' and notification_id is null and created_at > now()-interval '20 seconds') then
    raise exception 'Wait a few seconds before starting another test' using errcode='P0001';
  end if;
  insert into public.notification_deliveries(club_id,user_id,collapse_key,title,body,url,next_attempt_at)
  values(v_club,v_user,'test','🔒 Lock-screen test',
         'It arrived. Open GangGang to see how long it took.','/settings?locktest=1',now()+interval '60 seconds')
  returning id into v_id;
  insert into chat_private.lock_tests values(v_id,v_user,v_sub.id,chat_private.subscription_stamp(v_sub));
  insert into chat_private.push_targets(delivery_id,subscription_id,subscription_stamp)
  values(v_id,v_sub.id,chat_private.subscription_stamp(v_sub));
  return v_id;
end;
$$;

create or replace function public.claim_push_deliveries(p_secret text, p_limit integer default 100)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  d public.notification_deliveries;
  v_subs jsonb;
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
    -- Recheck access after quiet hours and on every retry.
    if not exists (select 1 from public.club_members m where m.club_id=d.club_id
                     and m.user_id=d.user_id and m.status in ('active','paused'))
       or (d.collapse_key like 'chat:%' and not exists (
          select 1 from public.chat_channels c
           where c.club_id=d.club_id and 'chat:' || replace(c.id::text,'-','')=d.collapse_key
             and exists (select 1 from chat_private.recipients(c.id) r where r.user_id=d.user_id)))
       or (d.chat_message_id is not null and not exists (
          select 1 from public.chat_messages m where m.id=d.chat_message_id
            and m.deleted_at is null and (m.expires_at is null or m.expires_at > now())
            and exists (select 1 from chat_private.recipients(m.channel_id) r where r.user_id=d.user_id)))
    then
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


drop function public.push_delay_status();
create function public.push_delay_status(p_endpoint text default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  with mine as (
    select d.*, extract(epoch from (d.reached_at-d.sent_at)) as lag
    from public.notification_deliveries d
    where d.user_id=auth.uid() and d.created_at>now()-interval '3 days'
  ), normal as (
    -- Ordinary delivery history is account-wide; tests below are device-specific.
    select * from mine where coalesce(collapse_key,'') not in ('test','checkin','call')
      and reached_at is not null and sent_at is not null
  ), device_tests as (
    select d.* from mine d join chat_private.lock_tests lt on lt.delivery_id=d.id and lt.user_id=d.user_id
      join public.push_subscriptions s on s.id=lt.subscription_id and s.user_id=auth.uid()
        and chat_private.subscription_stamp(s)=lt.subscription_stamp
    where s.endpoint=p_endpoint and d.collapse_key='test' and d.notification_id is null
  )
  select jsonb_build_object(
    'measured',(select count(*) from normal),
    'late',(select count(*) from normal where lag>120),
    'last_late_at',(select max(reached_at) from normal where lag>120),
    'typical_late_minutes',(select round(percentile_cont(0.5) within group(order by lag)/60) from normal where lag>120),
    'last_good_test_at',(select max(reached_at) from device_tests where lag<=120),
    'test',(select jsonb_build_object('id',id,'created_at',created_at,
       'due_at',case when sent_at is null then next_attempt_at end,
       'sent_at',sent_at,'reached_at',reached_at,'status',status)
       from device_tests order by created_at desc,id desc limit 1));
$$;
revoke all on function public.send_lock_test(text),public.push_delay_status(text) from public,anon,authenticated;
grant execute on function public.send_lock_test(text),public.push_delay_status(text) to authenticated;
revoke all on function public.claim_push_deliveries(text,integer) from public,anon,authenticated;
