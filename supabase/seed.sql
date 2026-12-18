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
