-- pgTAP: Google profile mapping and member-created invitation links.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(20);

-- Google-style metadata on sign-up
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000005a1', 'admin@inv.test', '{}'),
  ('00000000-0000-4000-8000-0000000005b1', 'member@inv.test', '{}'),
  ('00000000-0000-4000-8000-0000000005c1', 'newbie@gmail.test',
     '{"full_name": "Jonas Van Der Berg", "avatar_url": "https://lh3.googleusercontent.com/a/x"}'),
  ('00000000-0000-4000-8000-0000000005d1', 'second@gmail.test', '{"name": "Second Person"}'),
  ('00000000-0000-4000-8000-0000000005e1', 'stranger@gmail.test', '{"picture": "http://insecure/x.png"}');

select is((select first_name || '|' || last_name from public.profiles where id = '00000000-0000-4000-8000-0000000005c1'),
  'Jonas|Van Der Berg', 'Google full_name split into first and last name');
select is((select avatar_url from public.profiles where id = '00000000-0000-4000-8000-0000000005c1'),
  'https://lh3.googleusercontent.com/a/x', 'Google avatar stored');
select is((select avatar_url from public.profiles where id = '00000000-0000-4000-8000-0000000005e1'),
  null, 'non-https avatar ignored');

insert into public.clubs (id, name) values ('00000000-0000-4000-8000-00000000a0e1', 'Invite Club');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-00000000a0e1');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-00000000a0e1', '00000000-0000-4000-8000-0000000005a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-00000000a0e1', '00000000-0000-4000-8000-0000000005b1', 'member', 'active');
update public.profiles set first_name = 'Mia' where id = '00000000-0000-4000-8000-0000000005b1';

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create temp table inv (token text, id uuid);
grant all on inv to authenticated, anon;

-- Member invites
select pg_temp.login('00000000-0000-4000-8000-0000000005b1');
insert into inv select token, id from public.create_invitation('00000000-0000-4000-8000-00000000a0e1', 'Jonas', 'Jonas@Gmail.test');
select ok((select token ~ '^[0-9a-f]{48}$' from inv), 'invitation token is 48 hex chars (192 bits)');
select is((select email from public.invitations where id = (select id from inv)), 'jonas@gmail.test',
  'email normalised to lowercase');
select throws_ok(
  $$ insert into public.invitations (club_id) values ('00000000-0000-4000-8000-00000000a0e1') $$,
  '42501', null, 'direct inserts are not allowed');

-- Strangers cannot invite
select pg_temp.login('00000000-0000-4000-8000-0000000005e1');
select throws_ok($$ select public.create_invitation('00000000-0000-4000-8000-00000000a0e1') $$,
  '42501', null, 'non-members cannot create invitations');
select is((select count(*)::int from public.invitations), 0, 'non-members cannot see invitations');

-- Anonymous preview
reset role;
set local role anon;
select is(public.get_invitation((select token from inv)) ->> 'status', 'valid', 'anonymous visitor sees link status');
select is(public.get_invitation((select token from inv)) ->> 'inviter_first_name', 'Mia', 'preview shows inviter first name');
select is(public.get_invitation('nope') ->> 'status', 'not_found', 'unknown token → not_found');
select throws_ok($$ select * from public.invitations $$, '42501', null, 'anon cannot read invitations table');
reset role;

-- Accept
select pg_temp.login('00000000-0000-4000-8000-0000000005c1');
select is(public.accept_invitation_token((select token from inv)), '00000000-0000-4000-8000-00000000a0e1'::uuid,
  'new Google user redeems invitation');
select is((select count(*)::int from public.clubs), 1, 'new member can now read the club');

select pg_temp.login('00000000-0000-4000-8000-0000000005d1');
select throws_ok($$ select public.accept_invitation_token((select token from inv)) $$,
  'P0001', null, 'invitation is single-use');

reset role;
select is((select status::text || '|' || invited_by::text from public.club_members
           where user_id = '00000000-0000-4000-8000-0000000005c1'),
  'active|00000000-0000-4000-8000-0000000005b1', 'membership is active and records the inviter');
select is((select count(*)::int from public.organizer_rotation where user_id = '00000000-0000-4000-8000-0000000005c1'),
  1, 'new member joins the organizer rotation');

-- Expired & revoked
update public.invitations set expires_at = now() - interval '1 minute' where id = (select id from inv);
update public.invitations set accepted_at = null, accepted_by = null where id = (select id from inv);
select pg_temp.login('00000000-0000-4000-8000-0000000005d1');
select throws_ok($$ select public.accept_invitation_token((select token from inv)) $$,
  'P0001', null, 'expired invitation rejected');

-- Visibility & revoke rights
reset role;
select pg_temp.login('00000000-0000-4000-8000-0000000005b1');
insert into inv select token, id from public.create_invitation('00000000-0000-4000-8000-00000000a0e1', 'Other');
select pg_temp.login('00000000-0000-4000-8000-0000000005c1');
select throws_ok($$ select public.revoke_invitation((select id from inv where token <> (select min(token) from inv) limit 1)) $$,
  'P0001', null, 'members cannot revoke others'' invitations');
select pg_temp.login('00000000-0000-4000-8000-0000000005a1');
select is((select count(*)::int from public.invitations where club_id = '00000000-0000-4000-8000-00000000a0e1'), 2,
  'admin sees all club invitations');

reset role;
select * from finish();
rollback;
