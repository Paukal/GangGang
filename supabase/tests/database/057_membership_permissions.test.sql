-- Event permissions follow membership. Invitation links grant the member role.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select plan(12);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000057a1', 'admin@membership.test', '{}'),
  ('00000000-0000-4000-8000-0000000057b1', 'organizer@membership.test', '{}'),
  ('00000000-0000-4000-8000-0000000057c1', 'member@membership.test', '{}');
insert into public.clubs (id, name)
values ('00000000-0000-4000-8000-0000000057d1', 'Membership Test Club');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-0000000057d1');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000057d1', '00000000-0000-4000-8000-0000000057a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000057d1', '00000000-0000-4000-8000-0000000057b1', 'admin', 'paused'),
  ('00000000-0000-4000-8000-0000000057d1', '00000000-0000-4000-8000-0000000057c1', 'member', 'active');

insert into public.events (id, club_id, request_id, week_start, category, title, starts_at, organizer_id)
values ('00000000-0000-4000-8000-0000000057e1', '00000000-0000-4000-8000-0000000057d1',
        gen_random_uuid(), '2026-01-05', 'other', 'Club dinner', '2026-01-06 18:00+00',
        '00000000-0000-4000-8000-0000000057b1');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;

create function pg_temp.edit_event() returns text language sql as $$
  select (public.update_event('00000000-0000-4000-8000-0000000057e1',
    'other', 'Club dinner updated', '', '2026-01-06 18:00+00', null, 'Club room', null, null)).title;
$$;

select pg_temp.login('00000000-0000-4000-8000-0000000057b1');
select is(pg_temp.edit_event(), 'Club dinner updated', 'paused organizer can edit their own event');

reset role;
update public.club_members set status = 'former' where user_id = '00000000-0000-4000-8000-0000000057b1';
select pg_temp.login('00000000-0000-4000-8000-0000000057b1');
select throws_ok($$ select pg_temp.edit_event() $$,
  '42501', null, 'former organizer cannot edit their old event');
select throws_ok($$ select public.cancel_event('00000000-0000-4000-8000-0000000057e1') $$,
  '42501', null, 'former organizer cannot cancel their old event');

reset role;
create temp table links as select token, id from public.invitations with no data;
grant select, insert on links to authenticated;
select pg_temp.login('00000000-0000-4000-8000-0000000057c1');
insert into links select token, id
from public.create_invitation('00000000-0000-4000-8000-0000000057d1');
select throws_ok($$ select pg_temp.edit_event() $$,
  '42501', null, 'a current member with no ownership cannot edit the event');
select pg_temp.login('00000000-0000-4000-8000-0000000057a1');
select is(public.accept_invitation_token((select token from links)),
  '00000000-0000-4000-8000-0000000057d1'::uuid, 'an existing member can follow the link');
select ok(public.is_club_admin('00000000-0000-4000-8000-0000000057d1'),
  'following an invitation preserves an active admin role');
select ok((select accepted_at is null from public.invitations where id = (select id from links)),
  'following an invitation as a current member leaves it unused');
select pg_temp.login('00000000-0000-4000-8000-0000000057b1');
select is(public.accept_invitation_token((select token from links)),
  '00000000-0000-4000-8000-0000000057d1'::uuid, 'a former member can rejoin with an invitation');
select is((select role::text || ':' || status::text from public.club_members
  where user_id = '00000000-0000-4000-8000-0000000057b1'), 'member:active',
  'rejoining grants current membership without restoring admin privileges');
select is(pg_temp.edit_event(), 'Club dinner updated', 'a rejoined ordinary member can edit their own event');

reset role;
select throws_ok($$ delete from public.club_members
  where user_id = '00000000-0000-4000-8000-0000000057a1' $$,
  'P0001', null, 'deleting the final admin membership is refused');
select lives_ok($$ delete from public.clubs where id = '00000000-0000-4000-8000-0000000057d1' $$,
  'an explicit club deletion can still cascade to memberships');
select * from finish();
rollback;
