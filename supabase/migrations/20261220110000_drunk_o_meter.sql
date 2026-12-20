-- Drunk-o-meter (2026-12-20): an optional 0–100% on an "I'm out" / "I'm free" status, shown
-- in the story for everyone. Set when posting (start_out gains p_tipsy) and updated later by the
-- poster (set_out_tipsy; updates notify nobody, everyone sees them live). null = not shown.

alter table public.out_statuses
  add column tipsy smallint check (tipsy between 0 and 100),
  -- A random club emoji, picked once when posting (a surprise), shown next to the meter.
  add column tipsy_emoji text check (char_length(tipsy_emoji) <= 40);

drop function public.start_out(uuid, text, text, int, jsonb);

create function public.start_out(p_club_id uuid, p_mode text, p_note text, p_minutes integer, p_photo jsonb DEFAULT NULL::jsonb, p_tipsy smallint DEFAULT NULL::smallint)
 RETURNS out_statuses
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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

  insert into public.out_statuses (club_id, user_id, mode, note, until, pushed, tipsy, tipsy_emoji)
  values (p_club_id, v_uid, p_mode, v_note, v_until, v_push, p_tipsy,
          case when p_tipsy is not null then
            (select ':' || e.name || ':' from public.club_emoji e
              where e.club_id = p_club_id order by random() limit 1) end)
  returning * into v_row;

  v_name := coalesce(public.member_short_name(v_uid), 'Someone');
  v_time := case when p_minutes = 0 then 'tonight'
                 else 'until ' || to_char(v_until at time zone v_tz, 'HH24:MI') end;
  v_icon := case when p_mode = 'out' then '🍻' else '🙋' end;

  -- Post it in Meet (General if there's no Meet), with the photo; send_message checks the photo.
  select * into v_meet from public.chat_channels c
   where c.club_id = p_club_id and c.slug in ('weekly', 'general') and not c.is_archived
   order by (c.slug = 'weekly') desc limit 1;
  if v_meet.id is not null then
    perform set_config('gg.out_status', 'on', true);
    v_msg := public.send_message(
      v_meet.id,
      v_icon || ' ' || case when p_mode = 'out' then 'I''m out' else 'I''m free' end
        || case when v_note <> '' then ': ' || v_note else '' end
        || ' · ' || v_time || '. ' || case when p_mode = 'out' then 'Join me!' else 'Who''s in?' end
        || case when p_tipsy is not null then ' (Drunk-o-meter: ' || p_tipsy || '%)' else '' end,
      null,
      case when p_photo is null then '[]'::jsonb else jsonb_build_array(p_photo) end);
    perform set_config('gg.out_status', 'off', true);
    update public.out_statuses
       set chat_message_id = v_msg.id,
           photo = case when jsonb_array_length(v_msg.photos) > 0 then v_msg.photos -> 0 end
     where id = v_row.id
     returning * into v_row;
  elsif p_photo is not null then
    raise exception 'No chat to post the photo in' using errcode = 'P0001';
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
$function$
;

-- Change my drunk-o-meter while my status is on; null hides it.
create function public.set_out_tipsy(p_status_id uuid, p_tipsy smallint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_tipsy is not null and (p_tipsy < 0 or p_tipsy > 100) then
    raise exception 'The drunk-o-meter goes from 0 to 100%%' using errcode = 'P0001';
  end if;
  update public.out_statuses set tipsy = p_tipsy
   where id = p_status_id and user_id = (select auth.uid())
     and ended_at is null and until > now();
  if not found then
    raise exception 'Status not found' using errcode = '42501';
  end if;
end;
$$;

revoke execute on function public.start_out(uuid, text, text, int, jsonb, smallint) from public, anon;
grant execute on function public.start_out(uuid, text, text, int, jsonb, smallint) to authenticated;
revoke execute on function public.set_out_tipsy(uuid, smallint) from public, anon;
grant execute on function public.set_out_tipsy(uuid, smallint) to authenticated;
