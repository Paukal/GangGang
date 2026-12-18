-- =============================================================================
-- LOCAL DEVELOPMENT SEED ONLY — never run against production.
-- Creates one club and demo users. All passwords: password123
--   admin@ganggang.local   (admin)
--   aiste@ganggang.local   (member)
--   tomas@ganggang.local   (member)
--   rasa@ganggang.local    (member, paused)
-- Emails sent locally are caught by the Supabase mail catcher (see README).
-- =============================================================================

do $$
declare
  v_club uuid := '11111111-1111-4111-8111-111111111111';
  v_users jsonb := '[
    {"id": "aaaaaaaa-0000-4000-8000-000000000001", "email": "admin@ganggang.local", "first": "Admin", "last": "Gang", "role": "admin",  "status": "active"},
    {"id": "aaaaaaaa-0000-4000-8000-000000000002", "email": "aiste@ganggang.local", "first": "Aistė", "last": "Kazlauskė", "role": "member", "status": "active"},
    {"id": "aaaaaaaa-0000-4000-8000-000000000003", "email": "tomas@ganggang.local", "first": "Tomas", "last": "Petrauskas", "role": "member", "status": "active"},
    {"id": "aaaaaaaa-0000-4000-8000-000000000004", "email": "rasa@ganggang.local",  "first": "Rasa",  "last": "Jonaitė",    "role": "member", "status": "paused"}
  ]'::jsonb;
  u jsonb;
begin
  insert into public.clubs (id, name) values (v_club, 'GangGang') on conflict do nothing;
  insert into public.club_settings (club_id) values (v_club) on conflict do nothing;

  for u in select * from jsonb_array_elements(v_users) loop
    insert into auth.users (
      instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
      confirmation_token, recovery_token, email_change_token_new, email_change
    ) values (
      '00000000-0000-0000-0000-000000000000', (u ->> 'id')::uuid, 'authenticated', 'authenticated',
      u ->> 'email', extensions.crypt('password123', extensions.gen_salt('bf')), now(),
      '{"provider": "email", "providers": ["email"]}'::jsonb,
      jsonb_build_object('first_name', u ->> 'first', 'last_name', u ->> 'last'),
      now(), now(), '', '', '', ''
    ) on conflict (id) do nothing;

    insert into auth.identities (
      id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at
    ) values (
      gen_random_uuid(), (u ->> 'id')::uuid, u ->> 'id', 'email',
      jsonb_build_object('sub', u ->> 'id', 'email', u ->> 'email', 'email_verified', true),
      now(), now(), now()
    ) on conflict do nothing;

    insert into public.club_members (club_id, user_id, role, status, member_since)
    values (v_club, (u ->> 'id')::uuid, (u ->> 'role')::public.member_role,
            (u ->> 'status')::public.member_status, date '2024-09-01')
    on conflict (club_id, user_id) do nothing;
  end loop;
end
$$;

-- -----------------------------------------------------------------------------
-- Phase 2 demo data: last week (organized by Admin) and part of this week.
-- Rotation order comes from the club_members trigger: Admin, Aistė, Tomas, Rasa.
-- This week's organizer (Aistė) is assigned on first app load / scheduler tick.
-- Admin has NOT submitted this week, so the form is ready to try.
-- -----------------------------------------------------------------------------
do $$
declare
  v_club  uuid := '11111111-1111-4111-8111-111111111111';
  v_admin uuid := 'aaaaaaaa-0000-4000-8000-000000000001';
  v_aiste uuid := 'aaaaaaaa-0000-4000-8000-000000000002';
  v_tomas uuid := 'aaaaaaaa-0000-4000-8000-000000000003';
  v_ws    date := public.club_week_start(v_club);
  v_prev  public.weeks;
  v_cur   public.weeks;
begin
  v_prev := public.ensure_week(v_club, v_ws - 7);
  perform public.assign_organizer(v_prev.id);
  v_cur := public.ensure_week(v_club, v_ws);
  perform public.ensure_week(v_club, v_ws + 7);

  insert into public.weekly_availability (week_id, user_id, day, state)
  select w, u, d, s::public.availability_state
  from (values
    -- last week: everyone
    (v_prev.id, v_admin, array['available','available','maybe','unavailable','available','available','unavailable']),
    (v_prev.id, v_aiste, array['unavailable','available','available','maybe','available','maybe','unavailable']),
    (v_prev.id, v_tomas, array['maybe','available','unavailable','available','available','available','maybe']),
    -- this week: Aistė and Tomas
    (v_cur.id,  v_aiste, array['unavailable','maybe','available','available','available','maybe','unavailable']),
    (v_cur.id,  v_tomas, array['available','unavailable','available','maybe','available','available','unavailable'])
  ) as x(w, u, states)
  cross join lateral unnest(states) with ordinality as t(s, d)
  on conflict do nothing;

  insert into public.weekly_moods (week_id, user_id, score, comment, is_visible) values
    (v_prev.id, v_admin, 4, null, true),
    (v_prev.id, v_aiste, 5, 'Great gathering!', true),
    (v_cur.id,  v_aiste, 4, 'Looking forward to the weekend', true),
    (v_cur.id,  v_tomas, 2, 'Busy week at work', false)
  on conflict do nothing;
end
$$;

-- -----------------------------------------------------------------------------
-- Phase 3 demo: events. This week has no gathering yet, so this week's organizer
-- (Aistė) sees "create the event". Upcoming trip + Monthly Table, and a past
-- Monthly Table with selected topics for the archive.
-- -----------------------------------------------------------------------------
do $$
declare
  v_club  uuid := '11111111-1111-4111-8111-111111111111';
  v_admin uuid := 'aaaaaaaa-0000-4000-8000-000000000001';
  v_aiste uuid := 'aaaaaaaa-0000-4000-8000-000000000002';
  v_tomas uuid := 'aaaaaaaa-0000-4000-8000-000000000003';
  v_ws    date := public.club_week_start(v_club);
  v_at    timestamptz;
  v_past  uuid := gen_random_uuid();
  v_trip  uuid := gen_random_uuid();
  v_mt    uuid := gen_random_uuid();
  v_oldmt uuid := gen_random_uuid();
  v_t1    uuid := gen_random_uuid();
  v_t2    uuid := gen_random_uuid();
  v_t3    uuid := gen_random_uuid();
begin
  -- Last week's gathering (Friday 19:00 local).
  v_at := ((v_ws - 3)::timestamp + time '19:00') at time zone 'Europe/Vilnius';
  insert into public.events (id, club_id, request_id, week_start, category, title, description, starts_at, ends_at,
                             location, organizer_id, created_by)
  values (v_past, v_club, gen_random_uuid(), v_ws - 7, 'weekly', 'Board games at Admin''s', 'Bring snacks.',
          v_at, v_at + interval '4 hours', 'Gedimino pr. 1, Vilnius', v_admin, v_admin);

  -- Trip in ~2 weeks (Saturday 10:00).
  v_at := ((v_ws + 12)::timestamp + time '10:00') at time zone 'Europe/Vilnius';
  insert into public.events (id, club_id, request_id, week_start, category, title, description, starts_at, ends_at,
                             location, external_url, organizer_id, created_by)
  values (v_trip, v_club, gen_random_uuid(), v_ws + 7, 'trip', 'Hike in Trakai', 'Easy 12 km loop around the lakes, lunch after.',
          v_at, v_at + interval '7 hours', 'Trakai Island Castle', 'https://www.trakaipilis.lt', v_admin, v_admin);

  -- Next Monthly Table in ~3 weeks (Thursday 18:30), hosted by Tomas.
  v_at := ((v_ws + 24)::timestamp + time '18:30') at time zone 'Europe/Vilnius';
  insert into public.events (id, club_id, request_id, week_start, category, title, description, starts_at, ends_at,
                             location, organizer_id, host_id, created_by)
  values (v_mt, v_club, gen_random_uuid(), v_ws + 21, 'monthly_table', 'Monthly Table', 'Dinner and three topics.',
          v_at, v_at + interval '3 hours', 'Lokys restaurant', v_admin, v_tomas, v_admin);

  -- Last month's Monthly Table (archive).
  v_at := ((v_ws - 25)::timestamp + time '18:30') at time zone 'Europe/Vilnius';
  insert into public.events (id, club_id, request_id, week_start, category, title, starts_at, ends_at,
                             location, organizer_id, host_id, created_by)
  values (v_oldmt, v_club, gen_random_uuid(), v_ws - 28, 'monthly_table', 'Monthly Table: November',
          v_at, v_at + interval '3 hours', 'Cafe Neringa', v_admin, v_aiste, v_admin);

  insert into public.event_attendance (event_id, user_id, rsvp) values
    (v_past, v_admin, 'attending'), (v_past, v_aiste, 'attending'), (v_past, v_tomas, 'maybe'),
    (v_trip, v_admin, 'attending'), (v_trip, v_tomas, 'maybe'),
    (v_mt, v_admin, 'attending'), (v_mt, v_tomas, 'attending'), (v_mt, v_aiste, 'maybe'),
    (v_oldmt, v_admin, 'attending'), (v_oldmt, v_aiste, 'attending'), (v_oldmt, v_tomas, 'attending');

  insert into public.discussion_topics (id, event_id, club_id, proposed_by, title, details, selected) values
    (v_t1, v_mt, v_club, v_tomas, 'Should we all quit social media?', 'A month-long experiment?', false),
    (v_t2, v_mt, v_club, v_aiste, 'Best book of the year', '', false),
    (v_t3, v_mt, v_club, v_admin, 'Plans for a summer trip', 'Where and when.', false),
    (gen_random_uuid(), v_oldmt, v_club, v_aiste, 'Working from home: good or bad?', '', true),
    (gen_random_uuid(), v_oldmt, v_club, v_tomas, 'Favourite childhood games', '', true);

  insert into public.discussion_topic_votes (topic_id, user_id) values
    (v_t1, v_tomas), (v_t1, v_aiste), (v_t2, v_aiste), (v_t3, v_admin), (v_t3, v_tomas);
end
$$;

-- -----------------------------------------------------------------------------
-- Phase 4: local push dispatch. Postgres (in Docker) reaches the API gateway by
-- container name. Production sets project_url once by hand (see README).
-- -----------------------------------------------------------------------------
select vault.create_secret('http://supabase_kong_ganggang:8000', 'project_url', 'Base URL for pg_net calls to Edge Functions');

-- Demo chat: a short conversation in General (sent through the RPC so read states
-- and system behaviour match real use).
do $$
declare
  v_general uuid;
begin
  select id into v_general from public.chat_channels
   where club_id = '11111111-1111-4111-8111-111111111111' and slug = 'general';
  perform set_config('request.jwt.claims', json_build_object('sub', 'aaaaaaaa-0000-4000-8000-000000000003', 'role', 'authenticated')::text, true);
  perform public.send_message(v_general, 'Anyone up for bowling this week?');
  perform set_config('request.jwt.claims', json_build_object('sub', 'aaaaaaaa-0000-4000-8000-000000000002', 'role', 'authenticated')::text, true);
  perform public.send_message(v_general, 'Yes! Thursday works for me 🎳');
  perform set_config('request.jwt.claims', json_build_object('sub', 'aaaaaaaa-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);
  perform public.send_message(v_general, 'Count me in. Aistė, you''re organizing this week, right?');
  perform set_config('request.jwt.claims', '', true);
end $$;

-- The seed runs in one transaction, so everything above shares one timestamp.
-- Spread the demo conversation out and date memberships back, so unread counts
-- and ordering look like real use.
update public.club_members set created_at = now() - interval '60 days'
 where club_id = '11111111-1111-4111-8111-111111111111';
update public.chat_messages m
   set created_at = now() - x.ago, updated_at = now() - x.ago
  from (values ('Anyone up for bowling this week?', interval '3 hours'),
               ('Yes! Thursday works for me 🎳', interval '2 hours'),
               ('Count me in. Aistė, you''re organizing this week, right?', interval '1 hour')) as x(body, ago)
 where m.body = x.body;
update public.chat_read_states r
   set last_read_at = m.created_at
  from public.chat_messages m
 where m.sender_id = r.user_id and m.channel_id = r.channel_id and m.kind = 'user';
