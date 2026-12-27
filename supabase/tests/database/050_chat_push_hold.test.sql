-- pgTAP: chat pushes for someone who just read the chat wait, then go out only if still unread;
-- any chat push already read in the app is dropped instead of sent.
begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(9);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000050a1', 'a@ph.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000050b1', 'b@ph.test', '{"given_name":"Bob"}');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-0000000050f1', 'PH');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-0000000050f1');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000050f1', '00000000-0000-4000-8000-0000000050a1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000050f1', '00000000-0000-4000-8000-0000000050b1', 'member', 'active');
insert into public.chat_channels (id, club_id, slug, name, kind) values
  ('00000000-0000-4000-8000-0000000050c1', '00000000-0000-4000-8000-0000000050f1', 'ph-general', 'General', 'public');
insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values
  ('00000000-0000-4000-8000-0000000050b1', 'https://push.example/ph-b', 'k', 'a'),
  ('00000000-0000-4000-8000-0000000050b1', 'https://push.example/ph-b2', 'k', 'a');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.claim() returns jsonb language sql as $$
  select public.claim_push_deliveries((select decrypted_secret from vault.decrypted_secrets where name = 'push_dispatch_secret'));
$$;
create function pg_temp.bob_push(p_body text) returns public.notification_deliveries language sql as $$
  select d.* from public.notification_deliveries d join public.chat_messages m on m.id = d.chat_message_id
   where d.user_id = '00000000-0000-4000-8000-0000000050b1' and m.body = p_body;
$$;

-- Bob just read General, then Ann writes: his push waits instead of being skipped.
insert into public.chat_read_states (channel_id, user_id, last_read_at)
values ('00000000-0000-4000-8000-0000000050c1', '00000000-0000-4000-8000-0000000050b1', now() - interval '5 seconds');
select pg_temp.login('00000000-0000-4000-8000-0000000050a1');
select public.send_message('00000000-0000-4000-8000-0000000050c1', 'one');
reset role;
select ok((pg_temp.bob_push('one')).next_attempt_at > now() + interval '30 seconds',
  'just read the chat: the push waits');

-- Still unread when it's due: it goes out.
update public.notification_deliveries set next_attempt_at = now() where id = (pg_temp.bob_push('one')).id;
select is((select count(*)::int from jsonb_array_elements(pg_temp.claim())), 1, 'still unread when due: sent');

-- Read before it was sent: dropped.
select pg_temp.login('00000000-0000-4000-8000-0000000050a1');
select public.send_message('00000000-0000-4000-8000-0000000050c1', 'two');
reset role;
update public.notification_deliveries set next_attempt_at = now() where id = (pg_temp.bob_push('two')).id;
update public.chat_read_states set last_read_at = now() + interval '1 second'
 where user_id = '00000000-0000-4000-8000-0000000050b1';
select is((select count(*)::int from jsonb_array_elements(pg_temp.claim())), 0, 'read before sending: nothing goes out');
select is((pg_temp.bob_push('two')).status, 'skipped', 'it''s marked skipped');
select is((pg_temp.bob_push('two')).last_error, 'read in the app', 'because it was read in the app');

-- One of Bob's devices failed permanently, and the other needs a retry.
-- Reading the chat cancels the retry without hiding the previous failure.
select public.complete_push_deliveries(
  (select decrypted_secret from vault.decrypted_secrets where name='push_dispatch_secret'),
  jsonb_build_array(jsonb_build_object('id', (pg_temp.bob_push('one')).id, 'attempt', 1,
    'failed', jsonb_build_array('https://push.example/ph-b'), 'error', '400, 503')));
select is((pg_temp.bob_push('one')).status, 'pending', 'another device is due a retry');
update public.notification_deliveries set next_attempt_at = now() where id = (pg_temp.bob_push('one')).id;
insert into public.notification_deliveries(club_id,user_id,title,collapse_key)
  select club_id,user_id,title,'test' from pg_temp.bob_push('one') cross join generate_series(1,2);
create temp table batch as select public.claim_push_deliveries(
  (select decrypted_secret from vault.decrypted_secrets where name='push_dispatch_secret'), 1) as deliveries;
select is((select jsonb_array_length(deliveries) from batch),1,'a skipped retry leaves one slot for a due alert');
select is((select deliveries->0->>'collapse_key' from batch),'test','only the unrelated alert goes out');
select is((pg_temp.bob_push('one')).status,'failed','a permanent device failure remains visible after reading');

select * from finish();
rollback;
