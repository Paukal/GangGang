-- Spontaneous plans are shared with the club, even when Meet requires encrypted
-- chat. Keep status photos separate from both plaintext and encrypted chat files.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('out-photos', 'out-photos', false, 5242880, array['image/jpeg','image/webp']);

-- {club}/{member}/{random UUID}.{jpg|webp}. No overwrite or delete grants.
create policy "upload own club status photo" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'out-photos'
    and exists (
      select 1 from public.club_members m
       where m.user_id = (select auth.uid()) and m.status = 'active'
         and storage.objects.name ~ ('^' || m.club_id || '/' || m.user_id
             || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|webp)$')
    )
  );

-- The status SELECT policy also enforces club membership. Unattached uploads and
-- photos of ended statuses stop being readable without waiting for cleanup.
create policy "read current club status photo" on storage.objects for select to authenticated
  using (
    bucket_id = 'out-photos'
    and exists (
      select 1 from public.out_statuses s
       where s.club_id::text = split_part(storage.objects.name, '/', 1)
         and s.photo->>'bucket' = 'out-photos' and s.photo->>'path' = storage.objects.name
         and s.ended_at is null and s.until > statement_timestamp()
    )
  );

-- Existing clients omit p_mirror. Preserve their legacy post in unlocked channels
-- only. The new composer always uses p_mirror=false, even during rollout.
drop function public.start_out(uuid, text, text, integer, jsonb, smallint, smallint);
create function public.start_out(
  p_club_id uuid, p_mode text, p_note text, p_minutes integer,
  p_photo jsonb default null, p_tipsy smallint default null, p_hype smallint default null,
  p_mirror boolean default true
)
returns public.out_statuses
language plpgsql security definer set search_path = '' as $$
declare
  v_uid     uuid := (select auth.uid());
  v_tz      text;
  v_until   timestamptz;
  v_note    text := left(btrim(coalesce(p_note, '')), 140);
  v_row     public.out_statuses;
  v_meet    public.chat_channels;
  v_msg     public.chat_messages;
  v_name    text;
  v_time    text;
  v_push    boolean;
  v_icon    text;
  v_photo   jsonb;
begin
  if not exists (select 1 from public.club_members m
                 where m.club_id = p_club_id and m.user_id = v_uid and m.status = 'active') then
    raise exception 'Not a member of this club' using errcode = '42501';
  end if;
  if p_mode is null or p_mode not in ('out', 'free') then
    raise exception 'Choose "I''m out" or "I''m free"' using errcode = 'P0001';
  end if;
  select c.timezone into v_tz from public.clubs c where c.id = p_club_id;
  if p_minutes in (60, 120, 240) then
    v_until := now() + make_interval(mins => p_minutes);
  elsif p_minutes = 0 then
    -- Tonight: until 04:00 club time (the coming one).
    v_until := ((date_trunc('day', now() at time zone v_tz) + interval '4 hours'
                 + case when (now() at time zone v_tz)::time >= time '04:00' then interval '1 day'
                        else interval '0' end) at time zone v_tz);
  else
    raise exception 'Choose 1 h, 2 h, 4 h or tonight' using errcode = 'P0001';
  end if;
  if p_photo is not null and jsonb_typeof(p_photo) <> 'object' then
    raise exception 'One photo' using errcode = 'P0001';
  end if;

  if p_mirror then
    -- Lock before deciding whether to post. An admin cannot change the
    -- channel's encryption policy between this check and the chat insert.
    select * into v_meet from public.chat_channels c
     where c.club_id = p_club_id and c.slug in ('weekly', 'general') and not c.is_archived
     order by (c.slug = 'weekly') desc limit 1 for share;
    if p_photo is not null and (v_meet.id is null or v_meet.sealed_only) then
      raise exception 'Update the app to post a status photo' using errcode = 'P0001';
    end if;
  elsif p_photo is not null then
    if not coalesce(
        (p_photo->>'path') ~ ('^' || p_club_id || '/' || v_uid
          || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|webp)$')
        and (p_photo->>'w') ~ '^[1-9][0-9]{0,3}$'
        and (p_photo->>'h') ~ '^[1-9][0-9]{0,3}$'
        and exists (select 1 from storage.objects o where o.bucket_id = 'out-photos'
                     and o.name = p_photo->>'path' and o.created_at > clock_timestamp() - interval '1 hour')
        and not exists (select 1 from public.storage_cleanup q
                         where q.bucket = 'out-photos' and q.name = p_photo->>'path'),
        false) then
      raise exception 'Invalid status photo' using errcode = '22023';
    end if;
    v_photo := jsonb_build_object('bucket', 'out-photos', 'path', p_photo->>'path',
                                 'w', (p_photo->>'w')::int, 'h', (p_photo->>'h')::int);
  end if;

  -- One active status each: a new one replaces the old.
  update public.out_statuses set ended_at = now()
   where club_id = p_club_id and user_id = v_uid and ended_at is null and until > now();

  -- At most one push per person every 2 hours.
  v_push := not exists (select 1 from public.out_statuses s
                        where s.user_id = v_uid and s.club_id = p_club_id and s.pushed
                          and s.created_at > now() - interval '2 hours');

  if p_tipsy is not null and (p_tipsy < 0 or p_tipsy > 100) then
    raise exception 'The drunk-o-meter goes from 0 to 100%%' using errcode = 'P0001';
  end if;

  if p_hype is not null and (p_hype < 0 or p_hype > 100) then
    raise exception 'The hype meter goes from 0 to 100%%' using errcode = 'P0001';
  end if;

  insert into public.out_statuses (club_id, user_id, mode, note, until, pushed, tipsy, tipsy_emoji, hype, hype_emoji, photo)
  values (p_club_id, v_uid, p_mode, v_note, v_until, v_push, p_tipsy,
          case when p_tipsy is not null then
            (select ':' || e.name || ':' from public.club_emoji e
              where e.club_id = p_club_id order by random() limit 1) end,
          p_hype,
          case when p_hype is not null then
            (select ':' || e.name || ':' from public.club_emoji e
              where e.club_id = p_club_id order by random() limit 1) end, v_photo)
  returning * into v_row;

  v_name := coalesce(public.member_short_name(v_uid), 'Someone');
  v_time := case when p_minutes = 0 then 'tonight'
                 else 'until ' || to_char(v_until at time zone v_tz, 'HH24:MI') end;
  v_icon := case when p_mode = 'out' then '🍻' else '🙋' end;

  if v_meet.id is not null and not v_meet.sealed_only then
    perform set_config('gg.out_status', 'on', true);
    v_msg := public.send_message(
      v_meet.id,
      v_icon || ' ' || case when p_mode = 'out' then 'I''m out' else 'I''m free' end
        || case when v_note <> '' then ': ' || v_note else '' end
        || ' · ' || v_time || '. ' || case when p_mode = 'out' then 'Join me!' else 'Who''s in?' end
        || case when p_tipsy is not null then ' (Drunk-o-meter: ' || p_tipsy || '%)' else '' end
        || case when p_hype is not null then ' (Hype meter: ' || p_hype || '%)' else '' end,
      null,
      case when p_photo is null then '[]'::jsonb else jsonb_build_array(p_photo) end);
    perform set_config('gg.out_status', 'off', true);
    update public.out_statuses
       set chat_message_id = v_msg.id,
           photo = case when jsonb_array_length(v_msg.photos) > 0 then v_msg.photos -> 0 end
     where id = v_row.id
     returning * into v_row;
  end if;

  if v_push then
    perform public.enqueue_notifications(
      p_club_id,
      array(select u from unnest(public.active_member_ids(p_club_id)) as u where u <> v_uid),
      'spontaneous',
      v_icon || ' ' || v_name || case when p_mode = 'out' then ' is out' else ' is free' end
        || case when v_note <> '' then ': ' || v_note else '' end,
      initcap(left(v_time, 1)) || substr(v_time, 2) || '. Tap to join.',
      '/?out=' || v_row.id, 'out:' || v_row.id);
  end if;
  return v_row;
end;
$$;

-- Reuse the scheduled cleanup and its dispatch queue. The one-day upload age
-- exceeds the attach window, and the five-minute grace preserves Undo.
alter function public.run_cleanup() set schema chat_private;
create function public.run_cleanup()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_result jsonb := chat_private.run_cleanup();
  v_count int;
begin
  insert into public.storage_cleanup (bucket, name)
  select o.bucket_id, o.name from storage.objects o
   where o.bucket_id = 'out-photos' and o.created_at < now() - interval '1 day'
     and not exists (
       select 1 from public.out_statuses s
        where s.photo->>'bucket' = 'out-photos' and s.photo->>'path' = o.name
          and s.until > now() and (s.ended_at is null or s.ended_at > now() - interval '5 minutes')
     )
  on conflict (bucket, name) do nothing;
  get diagnostics v_count = row_count;
  if v_count > 0 then
    perform public.kick_push_dispatch();
  end if;
  return v_result || jsonb_build_object('status_photos', v_count);
end;
$$;

revoke all on function chat_private.run_cleanup(), public.run_cleanup() from public, anon, authenticated;
revoke all on function public.start_out(uuid,text,text,integer,jsonb,smallint,smallint,boolean) from public, anon;
grant execute on function public.start_out(uuid,text,text,integer,jsonb,smallint,smallint,boolean) to authenticated;
