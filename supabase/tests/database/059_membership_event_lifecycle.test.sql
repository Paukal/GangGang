-- Outstanding sponsorship, organizer duties and photo awards are checked
-- against current membership and event records at the point of use.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select plan(32);

create function pg_temp.key(p_suffix text) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-' || lpad(p_suffix, 12, '0'))::uuid;
$$;
create function pg_temp.login(p_user text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', pg_temp.key(p_user), 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;

insert into auth.users (id, email) values
  (pg_temp.key('59a'), 'admin@lifecycle.test'),
  (pg_temp.key('59b'), 'org@lifecycle.test'),
  (pg_temp.key('59c'), 'volunteer@lifecycle.test'),
  (pg_temp.key('59d'), 'member@lifecycle.test'),
  (pg_temp.key('59e'), 'guest@lifecycle.test');
insert into public.clubs (id, name) values
  (pg_temp.key('59f'), 'Lifecycle Club'), (pg_temp.key('59ff'), 'Other Club');
insert into public.club_settings (club_id, scores_since) values (pg_temp.key('59f'), current_date - 2);
insert into public.club_members (club_id, user_id, role, status) values
  (pg_temp.key('59f'), pg_temp.key('59a'), 'admin', 'active'),
  (pg_temp.key('59f'), pg_temp.key('59b'), 'member', 'active'),
  (pg_temp.key('59f'), pg_temp.key('59c'), 'member', 'active'),
  (pg_temp.key('59f'), pg_temp.key('59d'), 'member', 'active');

create temp table links as select token, invited_by from public.invitations with no data;
grant select, insert on links to authenticated;
select pg_temp.login('59b');
insert into links select token, invited_by from public.create_invitation(pg_temp.key('59f'));
select is(public.accept_invitation_token((select token from links where invited_by = pg_temp.key('59b'))),
  pg_temp.key('59f'), 'current member can follow their own invite without consuming it');

reset role;
update public.club_members set status = 'former' where user_id = pg_temp.key('59b');
select ok((select revoked_at is not null from public.invitations where invited_by = pg_temp.key('59b')),
  'departure revokes unused sponsorship atomically');
select pg_temp.login('59b');
select throws_ok($$ select public.accept_invitation_token((select token from links where invited_by = pg_temp.key('59b'))) $$,
  'P0001', null, 'former member cannot reactivate via their own invitation');
select pg_temp.login('59e');
select throws_ok($$ select public.accept_invitation_token((select token from links where invited_by = pg_temp.key('59b'))) $$,
  'P0001', null, 'guest cannot redeem stale sponsorship');
select pg_temp.login('59a');
insert into links select token, invited_by from public.create_invitation(pg_temp.key('59f'));
select pg_temp.login('59b');
select is(public.accept_invitation_token((select token from links where invited_by = pg_temp.key('59a'))),
  pg_temp.key('59f'), 'current member can sponsor a new invitation for a former member');
select pg_temp.login('59e');
select throws_ok($$ select public.accept_invitation_token((select token from links where invited_by = pg_temp.key('59a'))) $$,
  'P0001', null, 'used link cannot bring in a second account');
select throws_ok($$ select public.accept_invitation_token((select token from links where invited_by = pg_temp.key('59b'))) $$,
  'P0001', null, 'former sponsor regaining membership does not renew revoked links');

reset role;
insert into public.organizer_assignments (id, week_id, club_id, user_id, source)
values (pg_temp.key('59f2'), (public.ensure_week(pg_temp.key('59f'), public.club_week_start(pg_temp.key('59f'), now()))).id,
        pg_temp.key('59f'), pg_temp.key('59b'), 'override');
create temp table requests (volunteer text, id uuid);
grant insert, select on requests to authenticated;
select pg_temp.login('59c');
insert into requests values ('59c', public.volunteer_to_organize(pg_temp.key('59f2')));
select pg_temp.login('59d');
insert into requests values ('59d', public.volunteer_to_organize(pg_temp.key('59f2')));

reset role;
update public.club_members set status = 'paused' where user_id = pg_temp.key('59c');
select is((select status from public.organizer_volunteers where user_id = pg_temp.key('59c')),
  'expired', 'pausing expires a pending request');
select pg_temp.login('59b');
select throws_ok($$ select public.respond_volunteer_request((select id from requests where volunteer = '59c'), true) $$,
  'P0001', null, 'current organizer cannot approve a paused volunteer');
select lives_ok($$ select public.respond_volunteer_request((select id from requests where volunteer = '59d'), true) $$,
  'current organizer can approve an eligible volunteer');
select is((select user_id from public.organizer_assignments where id = pg_temp.key('59f2')),
  pg_temp.key('59d'), 'eligible volunteer owns the turn after approval');

reset role;
update public.club_members set status = 'former' where user_id = pg_temp.key('59d');
select pg_temp.login('59d');
select throws_ok($$ select public.request_organizer_replacement(pg_temp.key('59f2')) $$,
  '42501', null, 'former organizer cannot request a replacement');
select throws_ok($$ select public.respond_volunteer_request((select id from requests where volunteer = '59c'), true) $$,
  '42501', null, 'former organizer cannot act on volunteer requests');
select pg_temp.login('59a');
select lives_ok($$ select public.override_organizer(pg_temp.key('59f2'), pg_temp.key('59b')) $$,
  'admin can assign the vacant turn to a current member');

create function pg_temp.event_receipt(p_club uuid) returns text language sql as $$
  select (public.create_event(p_club, pg_temp.key('59e1'), 'other', 'Lifecycle hike',
    '', now(), now() + interval '2 hours', 'Original location', null, null)).location;
$$;
select pg_temp.login('59b');
select is(pg_temp.event_receipt(pg_temp.key('59f')), 'Original location', 'current organizer creates event');
select throws_ok($$ select pg_temp.event_receipt(pg_temp.key('59ff')) $$, '42501', null,
  'retry must name the event club');
reset role;
update public.club_members set status = 'paused' where user_id = pg_temp.key('59b');
select pg_temp.login('59b');
select is(pg_temp.event_receipt(pg_temp.key('59f')), 'Original location', 'paused creator can still recover receipt');
reset role;
update public.club_members set status = 'former' where user_id = pg_temp.key('59b');
update public.events set location = 'Updated location' where request_id = pg_temp.key('59e1');
select pg_temp.login('59b');
select is((select count(*) from public.events), 0::bigint, 'former creator cannot read event');
select throws_ok($$ select pg_temp.event_receipt(pg_temp.key('59f')) $$, '42501', null,
  'former creator cannot receive updated event via retry');

reset role;
update public.club_members set status = 'active' where user_id in (pg_temp.key('59b'), pg_temp.key('59c'));
create function pg_temp.photo_path(p_user text) returns text language sql stable as $$
  select pg_temp.key('59f') || '/' || e.id || '/' || pg_temp.key(p_user) || '/photo.webp'
  from public.events e where e.request_id = pg_temp.key('59e1');
$$;
create function pg_temp.attach_photo(p_user text) returns void language sql as $$
  insert into public.event_photos (club_id, event_id, user_id, path)
  select e.club_id, e.id, pg_temp.key(p_user), pg_temp.photo_path(p_user)
  from public.events e where e.request_id = pg_temp.key('59e1');
$$;
create function pg_temp.checkin(p_here boolean) returns void language sql as $$
  select public.check_in(e.id, p_here) from public.events e where e.request_id = pg_temp.key('59e1');
$$;
create function pg_temp.photo_points(p_user text) returns int language sql as $$
  select coalesce(sum(l.points * l.delta), 0)::int
  from public.points_ledger l join public.events e on e.id = l.event_id
  where e.request_id = pg_temp.key('59e1') and l.user_id = pg_temp.key(p_user) and l.kind = 'photo';
$$;

select pg_temp.login('59c');
select pg_temp.checkin(true);
select throws_ok($$ select pg_temp.attach_photo('59c') $$, 'P0001', null, 'missing object is rejected');
reset role;
insert into storage.objects (bucket_id, name, owner_id)
values ('event-photos', pg_temp.photo_path('59c'), pg_temp.key('59a')::text);
select pg_temp.login('59c');
select throws_ok($$ select pg_temp.attach_photo('59c') $$, 'P0001', null, 'wrong object owner is rejected');
reset role;
-- Fixture only. Production object cleanup goes through the Storage API.
set local storage.allow_delete_query = 'true';
delete from storage.objects where bucket_id = 'event-photos' and name = pg_temp.photo_path('59c');
insert into storage.objects (bucket_id, name, owner_id)
values ('event-photos', pg_temp.photo_path('59c'), pg_temp.key('59c')::text),
       ('event-photos', pg_temp.photo_path('59b'), pg_temp.key('59b')::text);
select pg_temp.login('59c');
select lives_ok($$ select pg_temp.attach_photo('59c') $$, 'member can attach their uploaded photo');
select is(pg_temp.photo_points('59c'), 5, 'current check-in qualifies');
select pg_temp.checkin(false);
select is(pg_temp.photo_points('59c'), 0, 'withdrawing check-in removes provisional photo points');
select pg_temp.checkin(true);
select is(pg_temp.photo_points('59c'), 5, 'checking back in restores the valid award');

select pg_temp.login('59b');
select pg_temp.attach_photo('59b');
select is(pg_temp.photo_points('59b'), 5, 'organizer provisionally qualifies without a check-in');
select pg_temp.login('59a');
select public.set_event_organizer(id, pg_temp.key('59a')) from public.events where request_id = pg_temp.key('59e1');
select is(pg_temp.photo_points('59b'), 0, 'changing the organizer removes unsupported provisional points');
select public.confirm_attendance(id, array[pg_temp.key('59b')]) from public.events
  where request_id = pg_temp.key('59e1');
select is(pg_temp.photo_points('59c'), 0, 'organizer confirmation retracts excluded attendees');
select is(pg_temp.photo_points('59b'), 5, 'confirmed attendance preserves photo points');
reset role;
delete from storage.objects where bucket_id = 'event-photos' and name = pg_temp.photo_path('59b');
select is(pg_temp.photo_points('59b'), 0, 'removing the storage object removes its photo award');
insert into storage.objects (bucket_id, name, owner_id)
values ('event-photos', pg_temp.photo_path('59b'), pg_temp.key('59b')::text);
delete from public.event_photos where path = pg_temp.photo_path('59b');
select pg_temp.login('59b');
select pg_temp.attach_photo('59b');
select is(pg_temp.photo_points('59b'), 5, 'a new valid photo earns points after confirmation');
select pg_temp.login('59a');
select public.cancel_event(id) from public.events where request_id = pg_temp.key('59e1');
select is(pg_temp.photo_points('59b'), 0, 'cancelling the event withdraws previously awarded photo points');

select * from finish();
rollback;
