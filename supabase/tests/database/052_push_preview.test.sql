-- An opted-in device can claim only a recent encrypted delivery. The worker
-- alone holds the device key. The server never learns or renders a snippet.
begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select plan(23);

create function pg_temp.ident(suffix text) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-0000000052' || suffix)::uuid
$$;
insert into auth.users (id, email) select pg_temp.ident(x), x || '@preview.test' from unnest(array['a1','b1']) x;
insert into public.clubs (id, name) values (pg_temp.ident('c1'), 'Preview Club');
insert into public.club_settings (club_id) values (pg_temp.ident('c1'));
insert into public.club_members (club_id, user_id, role, status)
select pg_temp.ident('c1'), pg_temp.ident(x), 'member', 'active' from unnest(array['a1','b1']) x;
insert into public.push_subscriptions (id, user_id, endpoint, p256dh, auth)
select pg_temp.ident(x), pg_temp.ident('b1'), 'https://push.example/' || x, 'key', 'auth'
  from unnest(array['d1','d2']) x;

create function pg_temp.send(p_id text, timer int default null) returns uuid language sql as $$
  with ch as (select id from public.chat_channels where club_id = pg_temp.ident('c1') and slug = 'general')
  select (public.send_sealed_message(ch.id, pg_temp.ident(p_id), 'header.envelope.signature',
    public.chat_key_roster(ch.id), clock_timestamp() + interval '1 minute', p_expires_in => timer)).id from ch
$$;

select set_config('request.jwt.claims', json_build_object('sub', pg_temp.ident('a1'), 'role', 'authenticated')::text, true);
set local role authenticated;
select throws_ok($$ select public.claim_chat_preview('x') $$, '42501', null, 'the preview RPC is service-only');
select public.chat_key_set(jsonb_build_object(
    'enc', jsonb_build_object('kty','EC','crv','P-256','x',repeat('x',43),'y',repeat('y',43)),
    'sig', jsonb_build_object('kty','EC','crv','P-256','x',repeat('x',43),'y',repeat('z',43))),
  'header..abcdefghijklmnop.ciphertext.abcdefghijklmnopqrstuv', repeat('a',64));
select set_config('test.message', pg_temp.send('e1')::text, true);
select set_config('test.timed', pg_temp.send('e2',60)::text, true);
select public.send_message((select id from public.chat_channels where club_id = pg_temp.ident('c1') and slug = 'general'),
  'legacy', pg_temp.ident('e3'));
reset role;

create temp table devices as
  select m.client_id, s->'preview'->>'token' as token, s->'preview'->>'user' as owner
  from jsonb_array_elements(public.claim_push_deliveries(
        (select decrypted_secret from vault.decrypted_secrets where name = 'push_dispatch_secret'))) d
  join public.notification_deliveries n on n.id = (d->>'id')::uuid
  join public.chat_messages m on m.id = n.chat_message_id
  cross join lateral jsonb_array_elements(d->'subscriptions') s;
select is((select count(distinct token)::int from devices where client_id = pg_temp.ident('e1')),
          2, 'independent tokens for two devices');
select is((select count(*)::int from devices where client_id = pg_temp.ident('e2') and token is null),
          2, 'timed messages never get a preview');
select is((select count(*)::int from devices where client_id = pg_temp.ident('e3') and token is null),
          2, 'legacy messages keep their existing notifications');
select is((select min(owner) from devices), pg_temp.ident('b1')::text, 'token is bound to the recipient');
select is(public.claim_chat_preview('wrong'), null::jsonb, 'invalid preview unavailable');
select is(public.claim_chat_preview((select min(token) from devices))->>'sealed',
          'header.envelope.signature', 'only the encrypted envelope is supplied');
select is(public.claim_chat_preview((select min(token) from devices)), null::jsonb, 'single-use token');
select is(public.claim_chat_preview((select max(token) from devices))->>'id',
          current_setting('test.message'), 'second device still gets its own message');

-- Mentions land under the chat tag too. Their source is notification_id
-- instead of a chat_message_id on the delivery.
insert into public.notifications (club_id,user_id,category,title,body,url,dedupe_key)
values (pg_temp.ident('c1'),pg_temp.ident('b1'),'mention','Someone mentioned you',
        'Encrypted message','/chat/general','mention:' || current_setting('test.message'));
select is((select chat_private.issue_preview(d,pg_temp.ident('d1'))->>'message'
           from public.notification_deliveries d join public.notifications n on n.id = d.notification_id
           where d.collapse_key like 'chat:%' and n.dedupe_key = 'mention:' || current_setting('test.message')),
         current_setting('test.message'), 'a grouped mention gets the matching encrypted preview');

create function pg_temp.issue() returns text language sql as $$
  select chat_private.issue_preview(d,pg_temp.ident('d1'))->>'token'
  from public.notification_deliveries d where d.chat_message_id = current_setting('test.message')::uuid
$$;
select set_config('test.preview_token', pg_temp.issue(), true);
update public.push_action_tokens set expires_at = now() - interval '1 minute' where action = 'preview';
select is(public.claim_chat_preview(current_setting('test.preview_token')), null::jsonb, 'old token unavailable');
select set_config('test.preview_token', pg_temp.issue(), true);
update public.club_members set status = 'paused' where user_id = pg_temp.ident('b1');
select is(public.claim_chat_preview(current_setting('test.preview_token')), null::jsonb, 'access changed');
update public.club_members set status = 'active' where user_id = pg_temp.ident('b1');
select set_config('test.preview_token', pg_temp.issue(), true);
update public.push_subscriptions set user_id = pg_temp.ident('a1') where id = pg_temp.ident('d1');
select is(public.claim_chat_preview(current_setting('test.preview_token')), null::jsonb, 'device changed accounts');
update public.push_subscriptions set user_id = pg_temp.ident('b1') where id = pg_temp.ident('d1');
select set_config('test.preview_token', pg_temp.issue(), true);
delete from public.chat_messages where id = current_setting('test.message')::uuid;
select is(public.claim_chat_preview(current_setting('test.preview_token')), null::jsonb, 'cleared before claim');
-- A private chat uses a generic server body even for grouped messages.
-- A valid local preview ticket must survive both ordinary pushes and replies.
select set_config('request.jwt.claims',json_build_object('sub',pg_temp.ident('b1'),'role','authenticated')::text,true);
set local role authenticated;
select public.chat_key_set(jsonb_build_object(
    'enc', jsonb_build_object('kty','EC','crv','P-256','x',repeat('b',43),'y',repeat('y',43)),
    'sig', jsonb_build_object('kty','EC','crv','P-256','x',repeat('b',43),'y',repeat('z',43))),
  'header..abcdefghijklmnop.ciphertext.abcdefghijklmnopqrstuv',repeat('b',64));
select set_config('test.dm',(public.open_direct_chat(pg_temp.ident('c1'),pg_temp.ident('a1'))).id::text,true);
select set_config('test.dm_source',(public.send_message(current_setting('test.dm')::uuid,'Question')).id::text,true);
select set_config('request.jwt.claims',json_build_object('sub',pg_temp.ident('a1'),'role','authenticated')::text,true);
-- B is now away. Backdate the read state to avoid the 40-second hold on replies to a recently viewed chat.
reset role;
update public.chat_read_states set last_read_at=now()-interval '1 minute'
  where channel_id=current_setting('test.dm')::uuid and user_id=pg_temp.ident('b1');
set local role authenticated;
select public.send_sealed_message(current_setting('test.dm')::uuid,pg_temp.ident('f1'),'first.ciphertext.signature',
  public.chat_key_roster(current_setting('test.dm')::uuid),clock_timestamp()+interval '1 minute');
select public.send_sealed_message(current_setting('test.dm')::uuid,pg_temp.ident('f2'),'reply.ciphertext.signature',
  public.chat_key_roster(current_setting('test.dm')::uuid),clock_timestamp()+interval '1 minute',
  p_reply_to => current_setting('test.dm_source')::uuid);
reset role;
create temp table dm_previews as
  select distinct d->>'body' as body,public.claim_chat_preview(d->'subscriptions'->0->'preview'->>'token')->>'sealed' as wire
  from jsonb_array_elements(public.claim_push_deliveries(
    (select decrypted_secret from vault.decrypted_secrets where name='push_dispatch_secret'))) d
  where d->>'url' like '/chat/dm-%' and d->>'user_id'=pg_temp.ident('b1')::text;
select is((select array_agg(distinct body) from dm_previews),array['Open the private chat to view the message.'],
  'the direct push placeholder matches the local reader');
select is((select array_agg(wire order by wire) from dm_previews),array['first.ciphertext.signature','reply.ciphertext.signature'],
  'direct messages and replies both get working local preview tickets');

-- Retry a leased DM and its reply before cleanup. The plain delivery has
-- chat_message_id, the reply only the notification's reply:<message> key.
create function pg_temp.retry_dm() returns setof jsonb language plpgsql as $$
begin
  update public.notification_deliveries set next_attempt_at=now()
    where url like '/chat/dm-%' and user_id=pg_temp.ident('b1') and status='sending';
  return query select d from jsonb_array_elements(public.claim_push_deliveries(
    (select decrypted_secret from vault.decrypted_secrets where name='push_dispatch_secret'))) d
    where d->>'url' like '/chat/dm-%' and d->>'user_id'=pg_temp.ident('b1')::text;
end;
$$;
select is((select array_agg((d->>'chat_expires_at')::timestamptz) from pg_temp.retry_dm() d),
  array[now()+interval '24 hours',now()+interval '24 hours'],
  'the ordinary message and reply both report the original direct-chat deadline');
update public.chat_messages set expires_at=now()+interval '1 minute' where client_id=pg_temp.ident('f2');
select is((select array_agg((d->>'chat_expires_at')::timestamptz order by d->>'chat_expires_at')
           from pg_temp.retry_dm() d),array[now()+interval '1 minute',now()+interval '24 hours'],
  'a shorter timer wins even when the delivery references a notification');
update public.chat_messages set created_at=now()-interval '25 hours'
  where client_id in (pg_temp.ident('f1'),pg_temp.ident('f2'));
select is((select count(*) from pg_temp.retry_dm()),0::bigint,'skip overdue direct alerts while cleanup is pending');
select is((select count(*) from public.notification_deliveries
           where url like '/chat/dm-%' and user_id=pg_temp.ident('b1') and status='skipped'),2::bigint,
  'late ordinary and reply alerts are retired instead of being retried');

-- Temporary room expiry, message timers and current membership all bound
-- delivery, including on retries to previously eligible subscriptions.
set local role authenticated;
select set_config('test.room',(public.create_channel(pg_temp.ident('c1'),'Temporary room','',
  array[pg_temp.ident('b1')],1)).id::text,true);
select public.send_sealed_message(current_setting('test.room')::uuid,pg_temp.ident('f3'),'chat.ciphertext.signature',
  public.chat_key_roster(current_setting('test.room')::uuid),clock_timestamp()+interval '1 minute');
select public.send_sealed_message(current_setting('test.room')::uuid,pg_temp.ident('f4'),'timer.ciphertext.signature',
  public.chat_key_roster(current_setting('test.room')::uuid),clock_timestamp()+interval '1 minute',p_expires_in=>60);
reset role;
create function pg_temp.retry_room() returns setof jsonb language plpgsql as $$
begin
  update public.notification_deliveries set next_attempt_at=now()
    where collapse_key='chat:'||replace(current_setting('test.room'),'-','') and status in ('pending','sending');
  return query select d from jsonb_array_elements(public.claim_push_deliveries(
    (select decrypted_secret from vault.decrypted_secrets where name='push_dispatch_secret'))) d
    where d->>'collapse_key'='chat:'||replace(current_setting('test.room'),'-','');
end;
$$;
select is((select array_agg((d->>'chat_expires_at')::timestamptz order by d->>'chat_expires_at')
           from pg_temp.retry_room() d),array[now()+interval '1 minute',now()+interval '1 day'],
  'a temporary chat bounds delivery unless a message expires sooner');
update public.chat_messages set expires_at=now()-interval '1 second' where client_id=pg_temp.ident('f4');
select is((select count(*) from pg_temp.retry_room()),1::bigint,'the expired message is excluded on retry');
set local role authenticated;
select public.set_channel_access(current_setting('test.room')::uuid,array[pg_temp.ident('a1')]);
reset role;
select is((select count(*) from pg_temp.retry_room()),0::bigint,'a removed member receives no more retries');
select * from finish();
rollback;
