-- Revoked or paused sponsorship cannot authorize a new membership. Former
-- members can still return on a fresh invitation from a current member.
create or replace function public.create_invitation(p_club_id uuid, p_name text default null, p_email text default null)
returns public.invitations
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_result public.invitations;
begin
  perform 1 from public.club_members
  where club_id = p_club_id and user_id = v_uid and status = 'active'
  for no key update;
  if not found then
    raise exception 'Only active members can invite' using errcode = '42501';
  end if;
  if (select count(*) from public.invitations
      where invited_by = v_uid and accepted_at is null and revoked_at is null and expires_at > now()) >= 20 then
    raise exception 'You have too many open invitations. Revoke some first.' using errcode = 'P0001';
  end if;

  insert into public.invitations (club_id, invited_name, email, invited_by)
  values (p_club_id, nullif(btrim(p_name), ''), nullif(lower(btrim(p_email)), ''), v_uid)
  returning * into v_result;
  return v_result;
end;
$$;

create or replace function public.accept_invitation_token(p_token text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_inv public.invitations;
  v_status public.member_status;
begin
  if v_uid is null then
    raise exception 'Sign in first' using errcode = '42501';
  end if;

  select * into v_inv from public.invitations where token = p_token;
  if v_inv.id is null then
    raise exception 'This invitation link is not valid' using errcode = 'P0002';
  end if;

  -- Membership changes revoke links while already holding the membership
  -- row. Take membership locks in a common order before locking the link.
  perform 1 from public.club_members
  where club_id = v_inv.club_id and user_id in (v_inv.invited_by, v_uid)
  order by user_id
  for no key update;

  select status into v_status from public.club_members
  where club_id = v_inv.club_id and user_id = v_uid;
  if v_status in ('active', 'paused') then
    return v_inv.club_id;
  end if;

  if v_inv.invited_by is not distinct from v_uid
     or not exists (
       select 1 from public.club_members where club_id = v_inv.club_id
         and user_id = v_inv.invited_by and status = 'active'
     ) then
    raise exception 'Ask a current member for a new invitation.' using errcode = 'P0001';
  end if;

  select * into v_inv from public.invitations where id = v_inv.id for update;
  if not found then
    raise exception 'This invitation link is not valid' using errcode = 'P0002';
  end if;
  if v_inv.revoked_at is not null or v_inv.accepted_at is not null or v_inv.expires_at <= now() then
    raise exception 'This invitation has expired or was already used. Ask for a new link.' using errcode = 'P0001';
  end if;

  insert into public.club_members as membership (club_id, user_id, role, status, invited_by)
  values (v_inv.club_id, v_uid, 'member', 'active', v_inv.invited_by)
  on conflict (club_id, user_id) do update
    set role = 'member', status = 'active', invited_by = excluded.invited_by
    where membership.status in ('former', 'invited');

  if found then
    update public.invitations set accepted_by = v_uid, accepted_at = now() where id = v_inv.id;
  end if;
  return v_inv.club_id;
end;
$$;

-- Idempotency receipts must obey the same visibility rule as event reads,
-- even when the creator can no longer create events in that turn.
create or replace function public.create_event(p_club_id uuid, p_request_id uuid, p_category public.event_category,
  p_title text, p_description text, p_starts_at timestamptz, p_ends_at timestamptz, p_location text,
  p_external_url text, p_host_id uuid)
returns public.events
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_event public.events;
  v_past  boolean := p_starts_at < now() - interval '1 hour';
begin
  -- Idempotent retry: same request id → same event.
  select * into v_event from public.events where request_id = p_request_id;
  if v_event.id is not null then
    if v_event.created_by is distinct from v_uid or v_event.club_id is distinct from p_club_id then
      raise exception 'Duplicate request' using errcode = '42501';
    end if;
    perform 1 from public.club_members
    where club_id = v_event.club_id and user_id = v_uid and status in ('active', 'paused')
    for share;
    if not found then
      raise exception 'Club membership required' using errcode = '42501';
    end if;
    return v_event;
  end if;

  if p_category = 'monthly_table' then
    raise exception 'Monthly Table events are no longer available' using errcode = 'P0001';
  end if;
  if not public.can_create_event(p_club_id, p_category, p_starts_at) then
    raise exception 'Only admins, or this week''s organizer, can create this event' using errcode = '42501';
  end if;
  if v_past and not coalesce(public.is_club_admin(p_club_id), false) then
    raise exception 'The event can''t start in the past' using errcode = 'P0001';
  end if;

  insert into public.events (club_id, request_id, week_start, category, title, description,
                             starts_at, ends_at, location, external_url, organizer_id, created_by)
  values (p_club_id, p_request_id, public.club_week_start(p_club_id, p_starts_at), p_category,
          btrim(p_title), coalesce(btrim(p_description), ''), p_starts_at, p_ends_at,
          coalesce(btrim(p_location), ''), nullif(btrim(p_external_url), ''), v_uid, v_uid)
  returning * into v_event;

  -- The organizer is attending by default.
  insert into public.event_attendance (event_id, user_id, rsvp) values (v_event.id, v_uid, 'attending');

  if not v_past then
    perform public.enqueue_notifications(
      p_club_id, public.event_audience(v_event), 'event_created',
      'New event: ' || v_event.title,
      public.format_event_when(v_event) || '. '
        || coalesce(public.member_short_name(v_uid) || ' is organizing. ', '')
        || 'Let everyone know if you''re coming.',
      '/events/' || v_event.id, 'event_created:' || v_event.id);
  end if;
  return v_event;
end;
$$;

-- Each organizer transition holds the assignment and eligible memberships
-- through the update. Explicit day-to-day rotation actions require active
-- membership, as does creating an event during an assigned turn.
create or replace function public.request_organizer_replacement(p_week_id uuid, p_note text default null)
returns public.organizer_assignments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_a      public.organizer_assignments;
  v_result public.organizer_assignments;
begin
  v_a := public.resolve_turn(p_week_id);
  select * into v_a from public.organizer_assignments where id = v_a.id for update;
  perform 1 from public.club_members
  where club_id = v_a.club_id and user_id = v_uid and status = 'active'
  for share;
  if not found then
    raise exception 'Only active members can request a replacement' using errcode = '42501';
  end if;
  update public.organizer_assignments
     set status = 'replacement_requested', note = nullif(btrim(p_note), ''), skipped_by = v_uid,
         swap_settled = false
   where id = v_a.id and user_id = v_uid and status = 'assigned'
     and now() < public.turn_end_at(v_a.club_id, v_a.ends_on)
  returning * into v_result;
  if v_result.id is null then
    raise exception 'You are not the organizer of this week' using errcode = 'P0001';
  end if;

  perform public.offer_next_organizer(v_result.id);
  return v_result;
end;
$$;

create or replace function public.take_over_organizer(p_week_id uuid)
returns public.organizer_assignments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid      uuid := (select auth.uid());
  v_a        public.organizer_assignments;
  v_previous uuid;
  v_result   public.organizer_assignments;
begin
  v_a := public.resolve_turn(p_week_id);
  select * into v_a from public.organizer_assignments where id = v_a.id for update;
  perform 1 from public.club_members
  where club_id = v_a.club_id and user_id = v_uid and status = 'active'
  for share;
  if not found then
    raise exception 'Only active members can take over' using errcode = '42501';
  end if;

  v_previous := v_a.user_id;
  update public.organizer_assignments
     set user_id = v_uid, source = 'swap', status = 'assigned', assigned_by = v_uid, note = null,
         skipped_by = coalesce(skipped_by, v_previous), swap_settled = false
   where id = v_a.id and status = 'replacement_requested' and user_id <> v_uid
     and now() < public.turn_end_at(v_a.club_id, v_a.ends_on)
  returning * into v_result;
  if v_result.id is null then
    raise exception 'No replacement is needed for this week' using errcode = 'P0001';
  end if;

  update public.organizer_offers
     set status = case when user_id = v_uid then 'accepted' else 'expired' end, responded_at = now()
   where assignment_id = v_a.id and status = 'offered';

  perform public.enqueue_notifications(
    v_a.club_id, array[v_previous], 'organizer_replacement', 'Replacement found',
    coalesce(public.member_short_name(v_uid), 'Someone') || ' took over organizing '
      || public.turn_text(v_a.starts_on, v_a.ends_on) || '. You''ll take their next turn.',
    '/rotation', 'organizer_replaced:' || v_a.starts_on || ':' || v_uid);
  return v_result;
end;
$$;

create or replace function public.volunteer_to_organize(p_week_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_a       public.organizer_assignments;
  v_channel public.chat_channels;
  v_req     public.organizer_volunteers;
  v_msg     uuid;
  v_name    text;
begin
  v_a := public.resolve_turn(p_week_id);
  select * into v_a from public.organizer_assignments where id = v_a.id for update;
  perform 1 from public.club_members
  where club_id = v_a.club_id and user_id in (v_uid, v_a.user_id)
  order by user_id
  for share;
  if v_a.id is null or not public.can_volunteer(v_a.id, v_uid)
     or not exists (
       select 1 from public.club_members
       where club_id = v_a.club_id and user_id = v_a.user_id and status = 'active'
     ) then
    raise exception 'You can''t volunteer for this week' using errcode = 'P0001';
  end if;

  insert into public.organizer_volunteers (club_id, week_id, user_id, organizer_id, assignment_id)
  values (v_a.club_id, v_a.week_id, v_uid, v_a.user_id, v_a.id)
  returning * into v_req;

  v_name := coalesce(public.member_short_name(v_uid), 'Someone');
  v_channel := public.open_direct_chat(v_a.club_id, v_a.user_id);
  insert into public.chat_messages (channel_id, club_id, sender_id, kind, body, payload)
  values (v_channel.id, v_a.club_id, v_uid, 'system',
          '🙋 ' || v_name || ' would like to organize ' || public.turn_text(v_a.starts_on, v_a.ends_on)
            || ' instead of you.',
          jsonb_build_object('volunteer_request', v_req.id, 'status', 'pending'))
  returning id into v_msg;
  update public.organizer_volunteers set message_id = v_msg where id = v_req.id;

  perform public.enqueue_notifications(
    v_a.club_id, array[v_a.user_id], 'organizer_replacement',
    '🙋 ' || v_name || ' wants to organize'
      || case when v_a.ends_on - v_a.starts_on = 6 then ' this week' else ' your turn' end,
    'Open the chat to approve or decline.', '/chat/' || v_channel.slug,
    'volunteer:' || v_req.id);
  return v_req.id;
end;
$$;

create or replace function public.respond_volunteer_request(p_request_id uuid, p_approve boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_req   public.organizer_volunteers;
  v_a     public.organizer_assignments;
  v_name  text;
  v_other public.organizer_volunteers;
begin
  select * into v_req from public.organizer_volunteers where id = p_request_id;
  if v_req.id is null then
    raise exception 'Request not found' using errcode = 'P0001';
  end if;
  select * into v_a from public.organizer_assignments where id = v_req.assignment_id for update;
  -- Follow assignment -> memberships -> requests everywhere that transitions
  -- a volunteer. Removal holds only the membership before expiring requests.
  perform 1 from public.club_members
  where club_id = v_a.club_id and user_id in (v_uid, v_req.user_id)
  order by user_id
  for share;
  if v_a.id is null or not exists (
    select 1 from public.club_members m
    where m.club_id = v_a.club_id and m.user_id = v_uid and m.status = 'active'
      and (v_a.user_id = v_uid or m.role = 'admin')
  ) then
    raise exception 'Only this week''s organizer can answer' using errcode = '42501';
  end if;
  select * into v_req from public.organizer_volunteers where id = p_request_id for update;
  if not found or v_req.status <> 'pending' then
    raise exception 'This request has already been answered' using errcode = 'P0001';
  end if;
  v_name := coalesce(public.member_short_name(v_a.user_id), 'The organizer');

  if coalesce(p_approve, false) then
    if not exists (
      select 1 from public.club_members
      where club_id = v_a.club_id and user_id = v_req.user_id and status = 'active'
    ) then
      raise exception 'This volunteer is no longer an active member' using errcode = 'P0001';
    end if;
    if now() >= public.turn_end_at(v_a.club_id, v_a.ends_on) or v_a.status <> 'assigned' then
      raise exception 'This week can''t be handed over any more' using errcode = 'P0001';
    end if;
    -- Volunteering is an extra turn: nobody owes anybody a swap.
    update public.organizer_assignments
       set user_id = v_req.user_id, source = 'swap', status = 'assigned', note = 'Volunteered',
           assigned_by = v_uid, skipped_by = null, swap_settled = false, kept_turn = false
     where id = v_a.id;
    update public.organizer_volunteers set status = 'approved', responded_at = now()
     where id = v_req.id returning * into v_req;
    for v_other in
      update public.organizer_volunteers set status = 'expired', responded_at = now()
       where assignment_id = v_req.assignment_id and status = 'pending' returning *
    loop
      perform public.volunteer_message_status(v_other);
    end loop;
    perform public.enqueue_notifications(
      v_req.club_id, array[v_req.user_id], 'organizer_assigned',
      case when v_a.ends_on - v_a.starts_on = 6 then 'You''re organizing this week!' else 'You''re organizing!' end,
      v_name || ' said yes. '
        || case when v_a.unit = 'day' then 'Plan something: +10 if at least 2 others check in.'
                else 'Plan the meet: 2 others need to check in for +20.' end,
      '/events/new', 'volunteer_ok:' || v_req.id);
  else
    update public.organizer_volunteers set status = 'declined', responded_at = now()
     where id = v_req.id returning * into v_req;
    perform public.enqueue_notifications(
      v_req.club_id, array[v_req.user_id], 'organizer_replacement',
      v_name || case when v_a.ends_on - v_a.starts_on = 6 then ' is organizing this week' else ' is organizing' end,
      'Thanks for offering! Maybe next time.', '/rotation', 'volunteer_no:' || v_req.id);
  end if;
  perform public.volunteer_message_status(v_req);
end;
$$;

create or replace function public.override_organizer(p_week_id uuid, p_user_id uuid)
returns public.organizer_assignments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_a      public.organizer_assignments;
  v_week   public.weeks;
  v_result public.organizer_assignments;
begin
  v_a := public.resolve_turn(p_week_id);
  if v_a.id is null then
    -- A week without a turn yet (e.g. next week).
    select * into v_week from public.weeks where id = p_week_id;
    if v_week.id is null or not coalesce(public.is_club_admin(v_week.club_id), false) then
      raise exception 'Administrator role required' using errcode = '42501';
    end if;
    v_a := public.ensure_turn(v_week.club_id, v_week.week_start);
    if v_a.id is null then
      insert into public.organizer_assignments (club_id, week_id, user_id, source, assigned_by)
      values (v_week.club_id, v_week.id, p_user_id, 'override', (select auth.uid()))
      returning * into v_a;
    end if;
  end if;
  select * into v_a from public.organizer_assignments where id = v_a.id for update;
  perform 1 from public.club_members
  where club_id = v_a.club_id and user_id in (p_user_id, (select auth.uid()))
  order by user_id
  for share;
  if not coalesce(public.is_club_admin(v_a.club_id), false) then
    raise exception 'Administrator role required' using errcode = '42501';
  end if;
  if now() >= public.turn_end_at(v_a.club_id, v_a.ends_on) then
    raise exception 'This turn is already over' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.club_members
                 where club_id = v_a.club_id and user_id = p_user_id and status = 'active') then
    raise exception 'Organizer must be an active member' using errcode = 'P0001';
  end if;

  update public.organizer_assignments
     set user_id = p_user_id, source = 'override', status = 'assigned', assigned_by = (select auth.uid()),
         note = null, skipped_by = null, swap_settled = false, kept_turn = false
   where id = v_a.id
  returning * into v_result;

  update public.organizer_offers set status = 'expired', responded_at = now()
   where assignment_id = v_a.id and status = 'offered';

  perform public.enqueue_notifications(
    v_a.club_id, array[p_user_id], 'organizer_assigned',
    case when v_a.ends_on - v_a.starts_on = 6 then 'You''re organizing this week' else 'You''re organizing' end,
    'An administrator assigned you as organizer for ' || public.turn_text(v_a.starts_on, v_a.ends_on) || '.',
    '/rotation', 'organizer_assigned:' || v_a.starts_on || ':' || p_user_id);
  return v_result;
end;
$$;

-- Lock the event before changing presence, so final attendance and photo
-- award reconciliation cannot miss a concurrent check-in.
create or replace function public.check_in(p_event_id uuid, p_here boolean default true)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_event public.events;
begin
  -- Use the same event lock as attendance confirmation and photo awards.
  select * into v_event from public.events where id = p_event_id for no key update;
  if not found or not coalesce(public.is_club_member(v_event.club_id), false) then
    raise exception 'Event not found' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.club_members m
                  where m.club_id = v_event.club_id and m.user_id = v_uid and m.status in ('active', 'paused')) then
    raise exception 'Only club members can check in' using errcode = '42501';
  end if;
  if v_event.status <> 'scheduled' then
    raise exception 'This event was cancelled' using errcode = 'P0001';
  end if;
  if v_event.attendance_confirmed_at is not null or v_event.attendance_settled_at is not null then
    raise exception 'The list of who came is already final' using errcode = 'P0001';
  end if;
  if now() < v_event.starts_at - interval '1 hour' then
    raise exception 'Check-in opens 1 hour before the event starts' using errcode = 'P0001';
  end if;
  if now() > public.event_end(v_event) + interval '1 hour' then
    raise exception 'Check-in has closed' using errcode = 'P0001';
  end if;

  if p_here then
    insert into public.event_checkins (event_id, user_id, club_id, source)
    values (v_event.id, v_uid, v_event.club_id, 'self')
    on conflict (event_id, user_id) do nothing;
  else
    delete from public.event_checkins where event_id = v_event.id and user_id = v_uid;
  end if;
end;
$$;

create function membership_private.revoke_departing_member_requests()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_req public.organizer_volunteers;
begin
  if old.status <> 'active' then return null; end if;
  if tg_op = 'UPDATE' then
    if new.club_id = old.club_id and new.user_id = old.user_id and new.status = 'active' then
      return null;
    end if;
  end if;

  update public.invitations
     set revoked_at = now()
   where club_id = old.club_id and invited_by = old.user_id
     and accepted_at is null and revoked_at is null and expires_at > now();

  for v_req in
    update public.organizer_volunteers
       set status = 'expired', responded_at = now()
     where club_id = old.club_id and status = 'pending'
       and old.user_id in (user_id, organizer_id)
    returning *
  loop
    perform public.volunteer_message_status(v_req);
  end loop;

  return null;
end;
$$;
revoke all on function membership_private.revoke_departing_member_requests() from public, anon, authenticated;

create trigger club_members_revoke_departing_requests
  after update of club_id, user_id, status or delete on public.club_members
  for each row execute function membership_private.revoke_departing_member_requests();

update public.invitations i set revoked_at = now()
 where i.accepted_at is null and i.revoked_at is null and i.expires_at > now()
   and not exists (
     select 1 from public.club_members m
     where m.club_id = i.club_id and m.user_id = i.invited_by and m.status = 'active'
   );

with expired as (
  update public.organizer_volunteers v set status = 'expired', responded_at = now()
  where v.status = 'pending'
    and (
      not exists (select 1 from public.club_members m where m.club_id = v.club_id
                  and m.user_id = v.user_id and m.status = 'active')
      or not exists (select 1 from public.club_members m where m.club_id = v.club_id
                     and m.user_id = v.organizer_id and m.status = 'active')
    )
  returning v as request
)
select public.volunteer_message_status(expired.request) from expired;

-- Source of truth for both metadata admission and subsequent photo awards.
create function membership_private.has_event_photo_object(p_path text, p_owner uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from storage.objects o
    where o.bucket_id = 'event-photos' and o.name = p_path
      and coalesce(o.owner_id, o.owner::text) = p_owner::text
  );
$$;

create or replace function public.event_photos_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is not null and (select auth.uid()) is distinct from new.user_id then
    raise exception 'You can only add your own photo' using errcode = '42501';
  end if;
  perform 1 from public.events e
  where e.id = new.event_id and e.club_id = new.club_id
    and e.starts_at <= now() + interval '1 hour'
  for no key update;
  if not found then
    raise exception 'Photos can be added once the event has started' using errcode = 'P0001';
  end if;
  if not membership_private.has_event_photo_object(new.path, new.user_id) then
    raise exception 'Upload the photo before adding it to the event' using errcode = 'P0001';
  end if;
  if (select count(*) from public.event_photos p where p.event_id = new.event_id) >= 200 then
    raise exception 'This event already has 200 photos' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- An explicitly confirmed list replaces earlier provisional presence. Keep
-- counting the organizer by default until the organizer confirms the list.
create or replace function public.was_at_event(p_event public.events, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case when p_event.attendance_confirmed_at is not null then
           exists (select 1 from public.event_checkins c where c.event_id = p_event.id and c.user_id = p_user_id)
         else
           p_event.organizer_id = p_user_id
           or exists (select 1 from public.event_checkins c where c.event_id = p_event.id and c.user_id = p_user_id)
           or exists (select 1 from public.points_ledger l where l.event_id = p_event.id and l.user_id = p_user_id
                        and l.kind = 'attended' and l.delta > 0)
         end;
$$;

create or replace function public.award_event_photo(p_event_id uuid, p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event public.events;
  v_id uuid;
begin
  select * into v_event from public.events where id = p_event_id for no key update;
  if not found then return; end if;

  if v_event.status <> 'scheduled'
     or not coalesce(public.was_at_event(v_event, p_user_id), false)
     or not exists (
       select 1 from public.event_photos p
       where p.event_id = v_event.id and p.user_id = p_user_id
         and p.created_at <= public.event_end(v_event) + interval '48 hours'
         and membership_private.has_event_photo_object(p.path, p.user_id)
     ) then
    delete from public.points_ledger
    where event_id = v_event.id and user_id = p_user_id and kind = 'photo' and source = 'auto';
    return;
  end if;

  -- Keep legitimate earned points when a member later pauses or leaves,
  -- while retaining the existing eligibility rule for a new award.
  if not exists (select 1 from public.club_members m
                 where m.club_id = v_event.club_id and m.user_id = p_user_id and m.status = 'active') then
    return;
  end if;

  insert into public.points_ledger (club_id, user_id, kind, delta, points, event_id, source, reason)
  values (v_event.club_id, p_user_id, 'photo', 1, 5, v_event.id, 'auto', left('Photos of ' || v_event.title, 200))
  on conflict (event_id, user_id) where source = 'auto' and kind = 'photo' do nothing
  returning id into v_id;

  if v_id is not null then
    perform public.enqueue_notifications(
      v_event.club_id, array[p_user_id], 'points', '+5 for photos of ' || v_event.title,
      coalesce(public.member_rank_text(v_event.club_id, p_user_id), ''),
      '/leaderboard', 'points_photo:' || v_event.id || ':' || p_user_id);
  end if;
end;
$$;

create or replace function public.event_photos_points()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    perform public.award_event_photo(old.event_id, old.user_id);
  else
    perform public.award_event_photo(new.event_id, new.user_id);
  end if;
  return null;
end;
$$;

drop trigger event_checkins_photo_points on public.event_checkins;
create trigger event_checkins_photo_points after insert or delete on public.event_checkins
  for each row execute function public.event_photos_points();

create function membership_private.reconcile_event_photo_points()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid;
begin
  if tg_op = 'DELETE' then
    delete from public.points_ledger where event_id = old.id and kind = 'photo' and source = 'auto';
    return old;
  end if;

  for v_user_id in
    select p.user_id from public.event_photos p where p.event_id = new.id
    union
    select l.user_id from public.points_ledger l where l.event_id = new.id and l.kind = 'photo' and l.source = 'auto'
  loop
    perform public.award_event_photo(new.id, v_user_id);
  end loop;
  return null;
end;
$$;
create trigger events_photo_points
  after update of starts_at, ends_at, organizer_id, status, attendance_confirmed_at on public.events
  for each row
  when (old.starts_at is distinct from new.starts_at or old.ends_at is distinct from new.ends_at
     or old.organizer_id is distinct from new.organizer_id or old.status is distinct from new.status
     or old.attendance_confirmed_at is distinct from new.attendance_confirmed_at)
  execute function membership_private.reconcile_event_photo_points();
create trigger events_remove_photo_points
  before delete on public.events
  for each row execute function membership_private.reconcile_event_photo_points();

-- Storage deletions can also happen independently of photo metadata. Lock
-- the event before looking for a referencing photo, since its insert may be
-- finishing in another transaction. Keep Storage as the owner of its rows.
create function membership_private.event_photo_object_removed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event_part text := split_part(old.name, '/', 2);
  v_event_id uuid;
  v_user_id uuid;
begin
  if v_event_part !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then return null; end if;

  v_event_id := v_event_part::uuid;
  perform 1 from public.events where id = v_event_id for no key update;
  if not found then return null; end if;

  select user_id into v_user_id from public.event_photos where event_id = v_event_id and path = old.name;
  if found then
    perform public.award_event_photo(v_event_id, v_user_id);
  end if;
  return null;
end;
$$;
create trigger event_photo_object_removed after delete on storage.objects
  for each row when (old.bucket_id = 'event-photos')
  execute function membership_private.event_photo_object_removed();

revoke all on function membership_private.has_event_photo_object(text, uuid),
  membership_private.reconcile_event_photo_points(), membership_private.event_photo_object_removed()
  from public, anon, authenticated;

-- Repair invalid historical awards without removing anyone's gallery entry.
delete from public.points_ledger l
where l.kind = 'photo' and l.source = 'auto' and not exists (
  select 1 from public.events e
  where e.id = l.event_id and e.status = 'scheduled' and public.was_at_event(e, l.user_id)
    and exists (
      select 1 from public.event_photos p
      where p.event_id = e.id and p.user_id = l.user_id
        and p.created_at <= public.event_end(e) + interval '48 hours'
        and membership_private.has_event_photo_object(p.path, p.user_id)
    )
);
