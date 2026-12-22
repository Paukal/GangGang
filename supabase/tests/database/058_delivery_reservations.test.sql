-- Authorization and atomic public package transport. Signatures are opaque fixtures here.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select plan(19);

create function pg_temp.ident(suffix text) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-0000000058' || suffix)::uuid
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
create function pg_temp.ch() returns uuid language sql security definer as $$
  select id from public.chat_channels where club_id = pg_temp.ident('f0') and slug = 'private'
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
select public.chat_key_set(pg_temp.bundle('a'), pg_temp.backup(), pg_temp.verifier('a'));
select public.chat_device_keys(pg_temp.ident('01'), pg_temp.bundle('a'),
  (select jsonb_agg(jsonb_build_object('id',gen_random_uuid(),'signed','h.p.s')) from generate_series(1,64)));
select pg_temp.login('b1');
select public.chat_key_set(pg_temp.bundle('b'), pg_temp.backup(), pg_temp.verifier('b'));
select public.chat_device_keys(pg_temp.ident('01'), pg_temp.bundle('b'),
  (select jsonb_agg(jsonb_build_object('id',gen_random_uuid(),'signed','h.p.s')) from generate_series(1,64)));
reset role;
create function pg_temp.reserve(req uuid, client uuid default pg_temp.ident('30'), room uuid default pg_temp.ch())
returns jsonb language sql as $$
  select public.chat_claim_keys(room, public.chat_key_roster(room),
    array[pg_temp.ident('a1'),pg_temp.ident('b1')], req, client)
$$;
create function pg_temp.envelope(req text) returns text language sql as $$
  select translate(encode(convert_to(jsonb_build_object('request_id',pg_temp.ident(req))::text,'UTF8'),
      'base64'), E'+/=\n', '-_') || '.ciphertext.signature'
$$;
select pg_temp.login('a1');
select throws_ok($$ select * from chat_private.delivery_claims $$,'42501',null,'claim records are private');
select set_config('test.first', pg_temp.reserve(pg_temp.ident('10'))::text, true);
select is(pg_temp.reserve(pg_temp.ident('10')), current_setting('test.first')::jsonb,
  'a transport retry returns the original packages');
select throws_ok($$ select pg_temp.reserve(pg_temp.ident('10'), pg_temp.ident('31')) $$,
  'P7502',null,'one request cannot be reused for a different message');
select throws_ok($$ select public.chat_claim_keys(pg_temp.ch(), public.chat_key_roster(pg_temp.ch()),
  array[auth.uid()], pg_temp.ident('10'), pg_temp.ident('30')) $$,
  'P7502',null,'a retry cannot change the audience');
select is(public.chat_device_keys(pg_temp.ident('01'), pg_temp.bundle('a'), '[]'),
  '{"remaining":63}'::jsonb,'only a single key was spent');

select set_config('test.message',(public.send_sealed_message(pg_temp.ch(), pg_temp.ident('30'),
  pg_temp.envelope('10'),public.chat_key_roster(pg_temp.ch()),clock_timestamp()+interval '1 minute')).id::text,true);
select throws_ok($$ select pg_temp.reserve(pg_temp.ident('10')) $$,
  'P7502',null,'an accepted message closes its retry window');
select pg_temp.reserve(pg_temp.ident('11'));
select public.revise_sealed_message(current_setting('test.message')::uuid, 0,
  pg_temp.envelope('11'),public.chat_key_roster(pg_temp.ch()));
select pg_temp.reserve(pg_temp.ident('12'), pg_temp.ident('31'));
select set_config('test.live',(public.send_sealed_message(pg_temp.ch(),pg_temp.ident('31'),
  pg_temp.envelope('12'),public.chat_key_roster(pg_temp.ch()),clock_timestamp()+interval '1 minute',
  p_live_minutes => 15)).id::text,true);
select pg_temp.reserve(pg_temp.ident('13'), pg_temp.ident('31'));
select public.revise_sealed_message(current_setting('test.live')::uuid, 0,
  pg_temp.envelope('13'),public.chat_key_roster(pg_temp.ch()), true);
reset role;
select is((select count(*) from chat_private.delivery_claims where accepted_at is not null and response is null),
  4::bigint,'accepted messages, edits and live updates all clear their outstanding allocations');
select pg_temp.login('a1');
select pg_temp.reserve(pg_temp.ident('14'),pg_temp.ident('32'));
select set_config('test.schedule',public.schedule_sealed_message(pg_temp.ch(),pg_temp.ident('32'),
  pg_temp.envelope('14'),public.chat_key_roster(pg_temp.ch()),now()+interval '2 hours')::text,true);
select throws_ok($$ select pg_temp.reserve(pg_temp.ident('14'),pg_temp.ident('32')) $$,
  'P7502',null,'scheduled packages cannot be retrieved again');
select lives_ok($$ select pg_temp.reserve(gen_random_uuid()) from generate_series(1,8) $$,
  'normal sends can be prepared while a schedule is pending');
select throws_ok($$ select pg_temp.reserve(gen_random_uuid()) $$,
  'P7507',null,'unfinished sends have a per-recipient bound');
select throws_ok($$ select pg_temp.reserve(gen_random_uuid(),gen_random_uuid(),
  (select id from public.chat_channels where club_id=pg_temp.ident('f0') and slug='general')) $$,
  'P7507',null,'switching channels cannot reset the sender-recipient budget');
select pg_temp.login('b1');
select lives_ok($$ select pg_temp.reserve(pg_temp.ident('10')) $$,'each caller has an independent budget and ID space');
select is(public.chat_device_keys(pg_temp.ident('01'),pg_temp.bundle('b'),'[]'),
  '{"remaining":50}'::jsonb,'blocked claims and retries spend no extra packages');
select public.chat_remove_device(pg_temp.ident('01'));
select throws_ok($$ select pg_temp.reserve(pg_temp.ident('10')) $$,
  'P7502',null,'a signed-out device is excluded from retry responses');
select pg_temp.login('a1');
select lives_ok($$ select public.chat_claim_keys(pg_temp.ch(),public.chat_key_roster(pg_temp.ch()),
  array[auth.uid()],gen_random_uuid(),gen_random_uuid()) from generate_series(1,8) $$,
  'the caller can still address another audience');
select throws_ok($$ select public.chat_claim_keys(pg_temp.ch(),public.chat_key_roster(pg_temp.ch()),
  array[auth.uid()],gen_random_uuid(),gen_random_uuid()) $$,
  'P7507',null,'the sender budget also bounds claims with varying recipients');
select public.cancel_scheduled_message(current_setting('test.schedule')::uuid);
select throws_ok($$ select public.schedule_sealed_message(pg_temp.ch(),pg_temp.ident('32'),
  pg_temp.envelope('14'),public.chat_key_roster(pg_temp.ch()),now()+interval '2 hours') $$,
  'P0001',null,'retry with a real settled reservation cannot revive a cancelled schedule');
reset role;
update chat_private.delivery_claims set created_at = now() - interval '6 minutes';
select chat_private.cleanup_delivery_claims();
select is((select count(response) from chat_private.delivery_claims),0::bigint,
  'cleaning cached responses preserves accounting without storing package bodies');
update chat_private.delivery_claims set created_at = now() - interval '31 days';
select chat_private.cleanup_delivery_claims();
select is((select count(*) from chat_private.delivery_claims),0::bigint,'old accounting records expire');
select * from finish();
rollback;
