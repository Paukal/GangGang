-- Authorization and atomic public package transport. Signatures are opaque fixtures here.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select plan(38);

create function pg_temp.ident(suffix text) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-0000000054' || suffix)::uuid
$$;
create function pg_temp.login(suffix text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', pg_temp.ident(suffix), 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.bundle(seed text) returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'enc', jsonb_build_object('kty','EC','crv','P-256','x',repeat(seed,43),'y',repeat('y',43)),
    'sig', jsonb_build_object('kty','EC','crv','P-256','x',repeat(seed,43),'y',repeat('z',43)))
$$;
create function pg_temp.backup() returns text language sql immutable as $$
  select 'header..abcdefghijklmnop.ciphertext.abcdefghijklmnopqrstuv'::text
$$;
create function pg_temp.verifier(seed text) returns text language sql immutable as $$
  select encode(extensions.digest(repeat(seed, 43), 'sha256'), 'hex')
$$;
create function pg_temp.packages(variadic suffixes text[]) returns jsonb language sql as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', pg_temp.ident(suffix), 'signed', 'header.package.signature')), '[]')
  from unnest(suffixes) suffix
$$;
create function pg_temp.ch() returns uuid language sql security definer as $$
  select id from public.chat_channels where club_id = pg_temp.ident('f0') and slug = 'private'
$$;
create function pg_temp.claim() returns jsonb language sql as $$
  select public.chat_claim_keys(pg_temp.ch(), public.chat_key_roster(pg_temp.ch()),
    array[pg_temp.ident('a1'),pg_temp.ident('b1')], gen_random_uuid(), gen_random_uuid())
$$;

insert into auth.users (id, email, raw_user_meta_data)
select pg_temp.ident(x), x || '@delivery.test', jsonb_build_object('given_name', x)
  from unnest(array['a1','b1','c1']) x;
insert into public.clubs (id, name) values (pg_temp.ident('f0'), 'Delivery Club');
insert into public.club_settings (club_id) values (pg_temp.ident('f0'));
insert into public.club_members (club_id, user_id, role, status) values
  (pg_temp.ident('f0'), pg_temp.ident('a1'), 'member', 'active'),
  (pg_temp.ident('f0'), pg_temp.ident('b1'), 'member', 'active'),
  (pg_temp.ident('f0'), pg_temp.ident('c1'), 'admin', 'active');

select pg_temp.login('a1');
select public.create_channel(pg_temp.ident('f0'), 'Private', '', array[pg_temp.ident('b1')]);
select throws_ok($$ select public.chat_device_keys(pg_temp.ident('01'), pg_temp.bundle('a'), '[]') $$,
  'P7502', null, 'publication requires a registered account key');
select public.chat_key_set(pg_temp.bundle('a'), pg_temp.backup(), pg_temp.verifier('a'));
select throws_ok($$ select * from chat_private.delivery_packages $$, '42501', null, 'no direct package access');
select throws_ok($$ select public.chat_device_keys(pg_temp.ident('01'), pg_temp.bundle('b'), '[]') $$,
  'P7502', null, 'publication requires the caller’s current key');
select throws_ok($$ select public.chat_device_keys(pg_temp.ident('01'), pg_temp.bundle('a'),
  '[{"id":null,"signed":"h.p.s"}]') $$, '22023', null, 'rejects malformed entries');
select is(public.chat_device_keys(pg_temp.ident('01'), pg_temp.bundle('a'), pg_temp.packages('11','12')),
  '{"remaining":2}'::jsonb, 'publishes two packages');
select is(public.chat_device_keys(pg_temp.ident('01'), pg_temp.bundle('a'), pg_temp.packages('11','12')),
  '{"remaining":2}'::jsonb, 'publication retries do not duplicate packages');
select is(public.chat_delivery_status(pg_temp.ch()), jsonb_build_object(pg_temp.ident('a1'), true),
  'status lists enrolled members only');

select pg_temp.login('b1');
select public.chat_key_set(pg_temp.bundle('b'), pg_temp.backup(), pg_temp.verifier('b'));
select throws_ok($$ select pg_temp.claim() $$, 'P7505', null, 'needs an active device for every requested member');
select is(public.chat_delivery_status(pg_temp.ch()),
  jsonb_build_object(pg_temp.ident('a1'), true, pg_temp.ident('b1'), false),
  'an enrolled user without an active device is unavailable');
select is(public.chat_device_keys(pg_temp.ident('01'), pg_temp.bundle('b'), pg_temp.packages('11','12')),
  '{"remaining":2}'::jsonb, 'the same device and package IDs can belong to another account');
select is(public.chat_device_keys(pg_temp.ident('02'), pg_temp.bundle('b'), '[]'),
  '{"remaining":0}'::jsonb, 'a status call on an unknown device returns zero packages');
select is(public.chat_delivery_status(pg_temp.ch()),
  jsonb_build_object(pg_temp.ident('a1'), true, pg_temp.ident('b1'), true),
  'an empty status call does not activate the device');
select public.chat_device_keys(pg_temp.ident('02'), pg_temp.bundle('b'), pg_temp.packages('20'));
reset role;
update chat_private.delivery_packages set expires_at = clock_timestamp() - interval '1 minute'
where user_id = pg_temp.ident('b1') and id = pg_temp.ident('20');
select pg_temp.login('b1');
select is(public.chat_delivery_status(pg_temp.ch()),
  jsonb_build_object(pg_temp.ident('a1'), true, pg_temp.ident('b1'), true),
  'an exhausted device does not make the entire account unavailable');
select set_config('test.delivery_parked', pg_temp.claim()::text, true);
select is(jsonb_array_length(current_setting('test.delivery_parked')::jsonb), 2,
  'an account with an exhausted second device still gets a package');
select ok(not exists (
    select 1 from jsonb_array_elements(current_setting('test.delivery_parked')::jsonb) package
    where package->>'device' = pg_temp.ident('02')::text
  ), 'the exhausted device is parked');
select is(public.chat_device_keys(pg_temp.ident('01'), pg_temp.bundle('b'), '[]'),
  '{"remaining":1}'::jsonb, 'the account’s ready device supplied one package');
select public.chat_device_keys(pg_temp.ident('01'), pg_temp.bundle('b'), pg_temp.packages('13'));
select public.chat_device_keys(pg_temp.ident('02'), pg_temp.bundle('b'), pg_temp.packages('21','22'));
select pg_temp.login('a1');
select public.chat_device_keys(pg_temp.ident('01'), pg_temp.bundle('a'), pg_temp.packages('16'));
select pg_temp.login('b1');
select throws_ok($$ select public.chat_claim_keys(pg_temp.ch(), '{}', array[pg_temp.ident('b1')], gen_random_uuid(), gen_random_uuid()) $$,
  'P7502', null, 'does not claim against a stale roster');
select throws_ok($$ select public.chat_claim_keys(pg_temp.ch(), public.chat_key_roster(pg_temp.ch()),
  array[pg_temp.ident('a1')], gen_random_uuid(), gen_random_uuid()) $$, '22023', null, 'a claim must include its sender');

select pg_temp.login('c1');
select throws_ok($$ select public.chat_claim_keys(pg_temp.ch(), '{}', array[pg_temp.ident('c1')], gen_random_uuid(), gen_random_uuid()) $$,
  '42501', null, 'an administrator outside a private channel cannot claim');
select throws_ok($$ select public.chat_delivery_status(pg_temp.ch()) $$,
  '42501', null, 'an administrator outside a private channel cannot check availability');
select is(public.chat_remove_device(pg_temp.ident('02')), 'true'::jsonb, 'device removal is idempotent and owner-scoped');

select pg_temp.login('a1');
select set_config('test.delivery_claim_1', pg_temp.claim()::text, true);
select is(jsonb_array_length(current_setting('test.delivery_claim_1')::jsonb),
  3, 'claims exactly one package per device including the sender');
select is(public.chat_device_keys(pg_temp.ident('01'), pg_temp.bundle('a'), pg_temp.packages('11')),
  '{"remaining":1}'::jsonb, 'a claimed package cannot be republished');
select set_config('test.delivery_claim_2', pg_temp.claim()::text, true);
select ok(not exists (
    select 1 from jsonb_array_elements(current_setting('test.delivery_claim_1')::jsonb) a
    join jsonb_array_elements(current_setting('test.delivery_claim_2')::jsonb) b
      on a->>'user' = b->>'user' and a->>'id' = b->>'id'
  ), 'the next claim yields fresh packages for every device');
select public.chat_device_keys(pg_temp.ident('01'), pg_temp.bundle('a'), pg_temp.packages('13'));
select throws_ok($$ select pg_temp.claim() $$, 'P7505', null, 'an entirely exhausted account aborts the whole claim');
select is(public.chat_device_keys(pg_temp.ident('01'), pg_temp.bundle('a'), '[]'),
  '{"remaining":1}'::jsonb, 'a failed claim leaves packages on every other account');
select public.chat_remove_device(pg_temp.ident('0a'));
select public.chat_key_set(pg_temp.bundle('x'), pg_temp.backup(), pg_temp.verifier('x'),
  pg_temp.bundle('a'), repeat('a',43));
select is(public.chat_device_keys(pg_temp.ident('01'), pg_temp.bundle('x'), '[]'),
  '{"remaining":0}'::jsonb, 'rotation discards the previous device keys');
select is(public.chat_device_keys(pg_temp.ident('0a'), pg_temp.bundle('x'), '[]'),
  '{"remaining":0}'::jsonb, 'rotation discards removals from the previous identity');

select pg_temp.login('b1');
select public.chat_device_keys(pg_temp.ident('02'), pg_temp.bundle('b'), pg_temp.packages('23'));
select is(public.chat_remove_device(pg_temp.ident('02')), 'true'::jsonb, 'owner can remove their own device');
select throws_ok($$ select public.chat_device_keys(pg_temp.ident('02'), pg_temp.bundle('b'), pg_temp.packages('23','24')) $$,
  'P7506', null, 'late publication cannot restore a removed device even with new package IDs');
select throws_ok($$ select public.chat_device_keys(pg_temp.ident('02'), pg_temp.bundle('b'), '[]') $$,
  'P7506', null, 'an empty status reports that the old device was removed');
select is(public.chat_device_keys(pg_temp.ident('03'), pg_temp.bundle('b'), pg_temp.packages('25')),
  '{"remaining":1}'::jsonb, 'the same account can enroll a fresh device');

reset role;
update chat_private.delivery_devices set last_active = clock_timestamp() - interval '32 days'
where user_id = pg_temp.ident('b1') and device_id = pg_temp.ident('03');
update chat_private.removed_delivery_devices set expires_at = clock_timestamp() - interval '1 minute'
where user_id = pg_temp.ident('b1') and device_id = pg_temp.ident('02');
select chat_private.cleanup_delivery_keys();
select is((select count(*) from chat_private.delivery_devices
  where user_id = pg_temp.ident('b1') and device_id = pg_temp.ident('03')), 0::bigint,
  'cleanup removes devices after inactivity');
select is((select count(*) from chat_private.removed_delivery_devices
  where user_id = pg_temp.ident('b1') and device_id = pg_temp.ident('02')), 0::bigint,
  'cleanup removes expired device tombstones');

select pg_temp.login('a1');
select public.chat_device_keys(pg_temp.ident('01'), pg_temp.bundle('x'), pg_temp.packages('14'));
reset role;
update chat_private.delivery_packages set expires_at = clock_timestamp() - interval '1 minute'
where user_id = pg_temp.ident('a1') and id = pg_temp.ident('14');
select pg_temp.login('a1');
select throws_ok($$ select public.chat_claim_keys(pg_temp.ch(), public.chat_key_roster(pg_temp.ch()),
  array[pg_temp.ident('a1')], gen_random_uuid(), gen_random_uuid()) $$, 'P7505', null, 'an expired package cannot be claimed even before cleanup');
select is(public.chat_device_keys(pg_temp.ident('01'), pg_temp.bundle('x'), pg_temp.packages('14')),
  '{"remaining":0}'::jsonb, 'an expired package cannot be renewed by republishing it');
select public.chat_device_keys(pg_temp.ident('01'), pg_temp.bundle('x'), jsonb_agg(
  jsonb_build_object('id', gen_random_uuid(), 'signed', 'header.package.signature')
)) from generate_series(1,256);
select throws_ok($$ select public.chat_device_keys(pg_temp.ident('01'), pg_temp.bundle('x'), pg_temp.packages('15')) $$,
  'P7505', null, 'the available package limit is enforced');
select public.chat_device_keys(pg_temp.ident(lpad(i::text,2,'0')), pg_temp.bundle('x'),
  pg_temp.packages((30+i)::text))
  from generate_series(2,8) i;
select throws_ok($$ select public.chat_device_keys(pg_temp.ident('09'), pg_temp.bundle('x'), pg_temp.packages('39')) $$,
  'P7505', null, 'the active device limit is enforced');

select * from finish();
rollback;
