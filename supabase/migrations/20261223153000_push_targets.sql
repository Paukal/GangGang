-- Freeze the eligible devices at first dispatch, without duplicating their
-- endpoint or key material. A changed subscription is a different target.
create table chat_private.push_targets (
  delivery_id uuid not null references public.notification_deliveries(id) on delete cascade,
  subscription_id uuid not null,
  subscription_stamp bytea not null,
  outcome text not null default 'pending' check (outcome in ('pending','sent','gone','failed')),
  primary key (delivery_id, subscription_id)
);
alter table chat_private.push_targets enable row level security;
revoke all on chat_private.push_targets from public, anon, authenticated;

create function chat_private.subscription_stamp(s public.push_subscriptions)
returns bytea language sql stable set search_path = '' as $$
  select extensions.digest(jsonb_build_array(s.user_id,s.endpoint,s.p256dh,s.auth)::text,'sha256')
$$;
revoke all on function chat_private.subscription_stamp(public.push_subscriptions) from public, anon, authenticated;

-- Include work already leased by the previous dispatcher during a rolling upgrade.
insert into chat_private.push_targets(delivery_id, subscription_id, subscription_stamp)
  select d.id,s.id,chat_private.subscription_stamp(s)
  from public.notification_deliveries d join public.push_subscriptions s on s.user_id=d.user_id
  where d.status='sending'
    and (d.collapse_key is distinct from 'checkin' or s.endpoint not like 'https://web.push.apple.com/%');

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
          and (d.collapse_key is distinct from 'checkin' or s.endpoint not like 'https://web.push.apple.com/%');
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

create or replace function public.complete_push_deliveries(p_secret text, p_results jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  r jsonb;
  d public.notification_deliveries;
  s public.push_subscriptions;
  v_outcome text;
  v_pending boolean;
  v_failed boolean;
  v_sent boolean;
begin
  perform public.check_dispatch_secret(p_secret);
  for r in select * from jsonb_array_elements(coalesce(p_results,'[]')) loop
    -- An old dispatcher can finish a first attempt during deployment.
    -- A late result must never complete or retire a newer lease's devices.
    select * into d from public.notification_deliveries
      where id=(r->>'id')::uuid and status='sending'
        and attempts=coalesce((r->>'attempt')::integer,1) for update;
    if not found or not exists (select 1 from chat_private.push_targets t where t.delivery_id=d.id)
      then continue; end if;
    v_pending := false;
    for s in
      select ps.* from chat_private.push_targets t join public.push_subscriptions ps
        on ps.id=t.subscription_id and ps.user_id=d.user_id
          and chat_private.subscription_stamp(ps)=t.subscription_stamp
       where t.delivery_id=d.id and t.outcome='pending'
       order by ps.id for update of ps
    loop
      v_outcome := case
        when (r->'sent') ? s.endpoint then 'sent'
        when (r->'gone') ? s.endpoint then 'gone'
        when (r->'failed') ? s.endpoint or d.attempts >= 5 then 'failed'
        else 'pending' end;
      if v_outcome='pending' then
        v_pending := true;
        continue;
      end if;
      update chat_private.push_targets set outcome=v_outcome
        where delivery_id=d.id and subscription_id=s.id;
      if v_outcome='gone' then
        delete from public.push_subscriptions where id=s.id and user_id=d.user_id;
      elsif v_outcome='sent' then
        update public.push_subscriptions set last_success_at=now() where id=s.id and user_id=d.user_id;
      end if;
    end loop;
    select bool_or(outcome='failed'),bool_or(outcome='sent') into v_failed,v_sent
      from chat_private.push_targets where delivery_id=d.id;
    update public.notification_deliveries set
      status=case when v_pending then 'pending' when v_failed then 'failed'
                  when v_sent then 'sent' else 'skipped' end,
      sent_at=case when v_sent then coalesce(sent_at, now()) end,
      last_error=left(coalesce(r->>'error',case when v_failed then 'device delivery failed' end),500),
      next_attempt_at=now()+make_interval(mins => power(2, d.attempts-1)::int)
      where id=d.id;
  end loop;
end;
$$;
