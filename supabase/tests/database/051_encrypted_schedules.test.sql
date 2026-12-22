-- Server-side authorization and routing. Compact JOSE fixtures are opaque here.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select plan(27);

create function pg_temp.ident(suffix text) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-0000000043' || suffix)::uuid
$$;
create function pg_temp.login(suffix text) returns void language sql as $$
  select set_config('request.jwt.claims',
                    json_build_object('sub', pg_temp.ident(suffix), 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.ch(p_slug text) returns uuid language sql security definer as $$
  select id from public.chat_channels where club_id = pg_temp.ident('f0')
    and (slug = p_slug or (p_slug = 'dm' and kind = 'direct'))
$$;
create function pg_temp.bundle(seed text) returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'enc', jsonb_build_object('kty','EC','crv','P-256','x',repeat(seed,43),'y',repeat('y',43)),
    'sig', jsonb_build_object('kty','EC','crv','P-256','x',repeat(seed,43),'y',repeat('z',43)))
$$;
create function pg_temp.backup() returns text language sql immutable as $$
  select 'header..abcdefghijklmnop.ciphertext.abcdefghijklmnopqrstuv'::text
$$;
create function pg_temp.secret(seed text) returns text language sql immutable as $$
  select repeat(seed, 43)
$$;
create function pg_temp.verifier(seed text) returns text language sql immutable as $$
  select encode(extensions.digest(pg_temp.secret(seed), 'sha256'), 'hex')
$$;
insert into auth.users (id, email, raw_user_meta_data)
select pg_temp.ident(x), x || '@sealed.test', jsonb_build_object('given_name', x)
  from unnest(array['a1','b1','c1','d1','e1']) x;
insert into public.clubs (id, name) values (pg_temp.ident('f0'), 'Sealed Club');
insert into public.club_settings (club_id) values (pg_temp.ident('f0'));
insert into public.club_members (club_id, user_id, role, status) values
  (pg_temp.ident('f0'), pg_temp.ident('a1'), 'admin', 'active'),
  (pg_temp.ident('f0'), pg_temp.ident('b1'), 'member', 'active'),
  (pg_temp.ident('f0'), pg_temp.ident('c1'), 'member', 'active'),
  (pg_temp.ident('f0'), pg_temp.ident('d1'), 'member', 'paused'),
  (pg_temp.ident('f0'), pg_temp.ident('e1'), 'member', 'former');

create function pg_temp.queue(client text, old_id uuid default null, at_time timestamptz default now()+interval '2 hours')
returns uuid language sql as $$
  select public.schedule_sealed_message(pg_temp.ch('general'), pg_temp.ident(client),
    'header.ciphertext.signature', public.chat_key_roster(pg_temp.ch('general')), at_time, old_id,
    array[pg_temp.ident('a1')])
$$;

select pg_temp.login('a1');
select public.set_channel_sealed_only(pg_temp.ch('general'), true);
select public.chat_key_set(pg_temp.bundle('a'), pg_temp.backup(), pg_temp.verifier('a'));
select pg_temp.login('b1');
select throws_ok($$ select pg_temp.queue('01') $$,'P7502',null,'sender needs a key');
select public.chat_key_set(pg_temp.bundle('b'), pg_temp.backup(), pg_temp.verifier('b'));
select throws_ok($$ select public.schedule_message(pg_temp.ch('general'),'plain',now()+interval '1 hour') $$,
  '42501',null,'legacy writes still blocked');
select throws_ok($$ select pg_temp.queue('01',null,now()) $$,'22023',null,'too early');
select throws_ok($$ select pg_temp.queue('01',null,now()+interval '31 days') $$,'22023',null,'too late');
select throws_ok($$ select public.schedule_sealed_message(pg_temp.ch('general'), pg_temp.ident('01'),
   'plain text',public.chat_key_roster(pg_temp.ch('general')),now()+interval '1 day') $$,
   '22023',null,'requires opaque envelope');
select throws_ok($$ select public.schedule_sealed_message(pg_temp.ch('general'), pg_temp.ident('01'),
   'h.c.s','{}',now()+interval '1 day') $$,
   'P7502',null,'reject a stale audience before saving');
select set_config('test.first',pg_temp.queue('01')::text,true);
select is(pg_temp.queue('01'),current_setting('test.first')::uuid,'same submission is idempotent');
select is((select count(*) from public.chat_scheduled_messages where body = 'Encrypted message'
  and sealed_envelope='header.ciphertext.signature' and length(sealed_roster_hash)=64),1::bigint,'stores ciphertext and digest');
select pg_temp.login('a1');
select is((select count(*) from public.chat_scheduled_messages),0::bigint,'another member cannot read schedules');
select throws_ok($$ select pg_temp.queue('02',current_setting('test.first')::uuid) $$,'P0001',null,'cannot replace another person’s message');
select pg_temp.login('b1');
select set_config('test.second',pg_temp.queue('02',current_setting('test.first')::uuid)::text,true);
select is((select sealed_client_id from public.chat_scheduled_messages),pg_temp.ident('02'),'edit replaces old request');
select throws_ok($$ select pg_temp.queue('03',current_setting('test.first')::uuid) $$,'P0001',null,'stale tab cannot undo an edit');
select throws_ok($$ select pg_temp.queue('01') $$,'P0001',null,'lost original acknowledgement cannot undo a replacement');
select public.cancel_scheduled_message(pg_temp.queue('04'));
select throws_ok($$ select pg_temp.queue('04') $$,'P0001',null,'retry cannot revive a cancellation');
reset role;
select is(public.send_scheduled_messages(now()+interval '1 hour'),0,'nothing delivered early');
select is(public.send_scheduled_messages(now()+interval '3 hours'),1,'only latest edit delivered in encrypted-only chat');
select is((select payload->>'sealed' from public.chat_messages where client_id=pg_temp.ident('02')),
   'header.ciphertext.signature','message carries original envelope');
select is((select sender_id from public.chat_messages where client_id=pg_temp.ident('02')),
   pg_temp.ident('b1'),'delivery uses original author');
select is((select mentions from public.chat_messages where client_id=pg_temp.ident('02')),
   array[pg_temp.ident('a1')],'eligible mention survives delayed delivery');
select is((select count(*) from public.chat_scheduled_messages where sealed_envelope is not null),0::bigint,'no second ciphertext after delivery');
select is(public.send_scheduled_messages(now()+interval '3 hours'),0,'subsequent worker does not send twice');
select pg_temp.login('b1');
select throws_ok($$ select pg_temp.queue('02') $$,'P0001',null,'worker completion keeps a terminal receipt');
select set_config('test.stale',pg_temp.queue('05')::text,true);
select pg_temp.login('c1');
select public.chat_key_set(pg_temp.bundle('c'), pg_temp.backup(), pg_temp.verifier('c'));
reset role;
select is(public.send_scheduled_messages(now()+interval '3 hours'),0,'new key prevents delivery of a stale envelope');
select pg_temp.login('b1');
select is((select error from public.chat_scheduled_messages where id=current_setting('test.stale')::uuid and status='failed'),
   'P7502','membership or key change is visible to the sender');
select lives_ok($$ select pg_temp.queue('06',current_setting('test.stale')::uuid) $$,'author can re-encrypt and reschedule');
reset role;
update public.club_members set status='former' where user_id=pg_temp.ident('b1');
select is(public.send_scheduled_messages(now()+interval '3 hours'),0,'removed author cannot post');
select is((select count(*) from public.chat_messages where client_id in (pg_temp.ident('01'),pg_temp.ident('04'),
   pg_temp.ident('05'),pg_temp.ident('06'))),0::bigint,'no stale, cancelled or unauthorized posts');
select * from finish();
rollback;
