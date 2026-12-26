-- pgTAP: notifications record when they reach the phone; late ones are counted; lock-screen test.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(13);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000051a1', 'a@pd.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000051b1', 'b@pd.test', '{"given_name":"Bob"}');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-0000000051f1', 'PD');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-0000000051f1');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000051f1', '00000000-0000-4000-8000-0000000051a1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000051f1', '00000000-0000-4000-8000-0000000051b1', 'member', 'active');
insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values
  ('00000000-0000-4000-8000-0000000051a1', 'https://push.example/pd-a', 'k', 'a');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;


insert into public.push_subscriptions(user_id,endpoint,p256dh,auth) values
 ('00000000-0000-4000-8000-0000000051a1','https://push.example/pd-second','second','auth'),
 ('00000000-0000-4000-8000-0000000051b1','https://push.example/pd-b','b','auth');
select pg_temp.login('00000000-0000-4000-8000-0000000051a1');
select throws_ok($$ select public.send_lock_test('https://push.example/pd-b') $$,'P0001',null,'another account endpoint is not a target');
select throws_ok($$ select public.send_lock_test() $$,'P0001',null,'old clients cannot start ambiguous device tests');
select set_config('test.lock',public.send_lock_test('https://push.example/pd-a')::text,true);
select is(public.push_delay_status('https://push.example/pd-a')->'test'->>'id',current_setting('test.lock'),'initiating device sees its test');
select is(public.push_delay_status('https://push.example/pd-second')->'test','null'::jsonb,'another device sees no result for this test');
select is(public.push_delay_status()->'test','null'::jsonb,'account-wide history does not pretend to be this device');
reset role;
update public.notification_deliveries set next_attempt_at=now()-interval '1 second' where id=current_setting('test.lock')::uuid;
create temp table result as select item from jsonb_array_elements(public.claim_push_deliveries(
 (select decrypted_secret from vault.decrypted_secrets where name='push_dispatch_secret'))) item
 where item->>'id'=current_setting('test.lock');
select is((select jsonb_array_length(item->'subscriptions') from result),1,'dispatch targets exactly one subscription');
select is((select item->'subscriptions'->0->>'endpoint' from result),'https://push.example/pd-a','the chosen subscription is the initiating browser');
select is((select count(*) from chat_private.push_targets where delivery_id=current_setting('test.lock')::uuid),1::bigint,'one durable target is frozen');
select public.run_push_action((select item->>'reach' from result));
select pg_temp.login('00000000-0000-4000-8000-0000000051a1');
select ok((public.push_delay_status('https://push.example/pd-a')->'test'->>'reached_at') is not null,'initiating device gets its arrival');
select is(public.push_delay_status('https://push.example/pd-second')->>'last_good_test_at',null,'second device cannot inherit a good result');
reset role;
update public.push_subscriptions set auth='rotated' where endpoint='https://push.example/pd-a';
select pg_temp.login('00000000-0000-4000-8000-0000000051a1');
select is(public.push_delay_status('https://push.example/pd-a')->'test','null'::jsonb,'rotating subscription credentials invalidates the old device result');
select pg_temp.login('00000000-0000-4000-8000-0000000051b1');
select is(public.push_delay_status('https://push.example/pd-a')->'test','null'::jsonb,'other accounts cannot read device results');
select throws_ok($$select * from chat_private.lock_tests$$,'42501',null,'target records are private');
select * from finish();
rollback;
