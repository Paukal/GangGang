-- Server-side authorization and routing. Compact JOSE fixtures are opaque here.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select plan(109);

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
create function pg_temp.path(client text, sender text default 'b1', idx int default 0, p_slug text default 'private')
returns text language sql as $$
  select pg_temp.ch(p_slug) || '/' || pg_temp.ident(sender) || '/' || pg_temp.ident(client) || '/' || idx || '.bin'
$$;
create function pg_temp.send(client text, roster jsonb, paths text[] default '{}', timer int default null)
returns public.chat_messages language sql as $$
  select public.send_sealed_message(pg_temp.ch('private'), pg_temp.ident(client), 'header.envelope.signature',
    roster, clock_timestamp() + interval '1 minute', p_paths => paths, p_expires_in => timer)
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
insert into public.push_subscriptions (user_id, endpoint, p256dh, auth)
values (pg_temp.ident('c1'), 'https://push.example/c43', 'key', 'auth');

select pg_temp.login('b1');
select public.create_channel(pg_temp.ident('f0'), 'Private', '', array[pg_temp.ident('c1')]);
select public.open_direct_chat(pg_temp.ident('f0'), pg_temp.ident('d1'));
select throws_ok($$ select * from chat_private.keys $$, '42501', null, 'no key table access');
select throws_ok($$ select * from chat_private.accepted_sealed_sends $$, '42501', null, 'no accepted-send table access');
select is(public.chat_key_backup(), null::jsonb, 'new account has no backup');
select throws_ok($$ select public.chat_key_set(jsonb_set(pg_temp.bundle('b'), '{sig,d}', '"secret"'),
                                            pg_temp.backup(), pg_temp.verifier('b')) $$, '22023', null, 'reject private JWK fields');
select throws_ok($$ select public.chat_key_set(pg_temp.bundle('b') || '{"extra":1}', pg_temp.backup(), pg_temp.verifier('b')) $$,
  '22023', null, 'reject extra top-level fields');
select throws_ok($$ select public.chat_key_set(pg_temp.bundle('b'), 'plaintext', pg_temp.verifier('b')) $$,
  '22023', null, 'reject a non-JWE backup');
select throws_ok($$ select public.chat_key_set(pg_temp.bundle('b'), pg_temp.backup(), 'plain secret') $$,
  '22023', null, 'reject malformed replacement verifiers');
select throws_ok($$ select public.chat_key_set(pg_temp.bundle('b'), pg_temp.backup(), pg_temp.verifier('b'),
    pg_temp.bundle('x'), pg_temp.secret('x')) $$, 'P7503', null, 'rotation cannot register a missing key');
select public.chat_key_set(pg_temp.bundle('b'), pg_temp.backup(), pg_temp.verifier('b'));
select is(public.chat_key_backup(), jsonb_build_object('keys',pg_temp.bundle('b'),'backup',pg_temp.backup()),
  'only the caller retrieves their own backup');
select throws_ok($$ select public.chat_key_set(pg_temp.bundle('x'), pg_temp.backup(), pg_temp.verifier('x')) $$,
  'P7503', null, 'a second registration cannot overwrite keys');
select is(public.chat_key_roster(pg_temp.ch('general')), jsonb_build_object(
  pg_temp.ident('a1'),null,pg_temp.ident('b1'),pg_temp.bundle('b'),pg_temp.ident('c1'),null,pg_temp.ident('d1'),null),
  'the roster includes paused members and unregistered users, excluding former members');
select is(public.chat_key_roster(pg_temp.ch('dm')),
  jsonb_build_object(pg_temp.ident('b1'),pg_temp.bundle('b'),pg_temp.ident('d1'),null),
  'direct roster is exactly the two participants');
select set_config('test.unenrolled_roster', public.chat_key_roster(pg_temp.ch('private'))::text, true);
select lives_ok($$ select pg_temp.send('50', current_setting('test.unenrolled_roster')::jsonb) $$,
  'unenrolled group members do not prevent encrypted sends to enrolled members');
select throws_ok($$ select pg_temp.send('51',
    current_setting('test.unenrolled_roster')::jsonb - pg_temp.ident('c1')::text) $$,
  'P7502', null, 'the observed roster must include members with no key');
select lives_ok($$ select public.send_sealed_message(pg_temp.ch('general'), pg_temp.ident('54'),
    'header.envelope.signature', public.chat_key_roster(pg_temp.ch('general')), clock_timestamp() + interval '1 minute') $$,
  'missing keys, including paused members, do not stop club-wide posts');
select ok((select sealed_only from public.chat_channels where id = pg_temp.ch('private')),
  'new private chats require encrypted messages automatically');
select throws_ok($$ select public.send_sealed_message(pg_temp.ch('dm'), pg_temp.ident('51'),
    'header.envelope.signature', public.chat_key_roster(pg_temp.ch('dm')), clock_timestamp() + interval '1 minute') $$,
  'P7502', null, 'a direct chat still needs enrolled keys for both participants');
select throws_ok($$ select public.set_channel_sealed_only(pg_temp.ch('private'), true) $$,
  '42883', null, 'the old policy RPC is unavailable to channel creators');
-- Simulate rows that were already present when 8.6 was upgraded.
reset role;
alter table public.chat_channels drop constraint chat_channels_require_encryption;
update public.chat_channels set sealed_only=false where id in (pg_temp.ch('private'),pg_temp.ch('dm'));
select pg_temp.login('b1');
select public.send_message(pg_temp.ch('private'), 'mixed history', pg_temp.ident('52'));
select public.send_location(pg_temp.ch('private'), 1, 2, null, 15, pg_temp.ident('53'));
select public.send_message(pg_temp.ch('dm'), 'legacy history', pg_temp.ident('10'));
select set_config('test.draft', (public.schedule_message(pg_temp.ch('private'),'legacy draft',now()+interval '1 hour')).id::text,true);
reset role;
update public.chat_channels set sealed_only=true where not sealed_only;
alter table public.chat_channels add constraint chat_channels_require_encryption check (sealed_only);
select throws_ok($$ update public.chat_channels set sealed_only=false where id=pg_temp.ch('private') $$,
  '23514', null, 'the database rejects any downgrade, even by a privileged writer');
-- Fixture timestamps in this transaction otherwise tie with the next send.
reset role;
update public.chat_messages set created_at = now() - interval '1 minute'
 where channel_id = pg_temp.ch('private');
select pg_temp.login('c1');
select throws_ok($$ select pg_temp.send('51', public.chat_key_roster(pg_temp.ch('private'))) $$,
  'P7502', null, 'a sender must have registered a key');

select pg_temp.login('e1');
select throws_ok($$ select public.chat_key_roster(pg_temp.ch('general')) $$,
  '42501', null, 'a former member cannot fetch club keys');
select pg_temp.login('a1');
select throws_ok($$ select public.chat_key_roster(pg_temp.ch('private')) $$,
  '42501', null, 'an unpicked admin cannot fetch private channel keys');
select throws_ok($$ select public.chat_key_roster(pg_temp.ch('dm')) $$,
  '42501', null, 'an admin cannot fetch other people’s direct chat keys');
select throws_ok($$ select pg_temp.send('01','{}') $$,
  '42501', null, 'an unpicked admin cannot send');
select throws_ok($$ insert into storage.objects (bucket_id, name) values ('chat-sealed', pg_temp.path('01','a1')) $$,
  '42501', null, 'an unpicked admin cannot upload');

select pg_temp.login('c1');
select is(public.chat_key_backup(), null::jsonb, 'another account cannot retrieve the sender backup');
select public.chat_key_set(pg_temp.bundle('c'), pg_temp.backup(), pg_temp.verifier('c'));
select set_config('test.old_roster', public.chat_key_roster(pg_temp.ch('private'))::text, true);
select throws_ok($$ select public.chat_key_set(pg_temp.bundle('r'), pg_temp.backup(),
    pg_temp.verifier('r'), pg_temp.bundle('c')) $$,
  '42501', null, 'a session and current public keys are insufficient for replacement');
select throws_ok($$ select public.chat_key_set(pg_temp.bundle('r'), pg_temp.backup(),
    pg_temp.verifier('r'), pg_temp.bundle('c'), pg_temp.secret('x')) $$,
  '42501', null, 'an incorrect replacement secret is rejected');
select throws_ok($$ select public.chat_key_set(pg_temp.bundle('r'), pg_temp.backup(),
    pg_temp.verifier('c'), pg_temp.bundle('c'), pg_temp.secret('c')) $$,
  '22023', null, 'a replacement must install a new verifier');
select throws_ok($$ select public.chat_key_set(pg_temp.bundle('c'), pg_temp.backup(),
    pg_temp.verifier('r'), pg_temp.bundle('c'), pg_temp.secret('c')) $$,
  '22023', null, 'a replacement must install a new key bundle');
select public.chat_key_set(pg_temp.bundle('r'), pg_temp.backup(), pg_temp.verifier('r'),
    pg_temp.bundle('c'), pg_temp.secret('c'));
select throws_ok($$ select public.chat_key_set(pg_temp.bundle('x'), pg_temp.backup(),
    pg_temp.verifier('x'), pg_temp.bundle('c'), pg_temp.secret('c')) $$,
  'P7503', null, 'stale rotation rejected');
select throws_ok($$ select public.chat_key_set(pg_temp.bundle('x'), pg_temp.backup(),
    pg_temp.verifier('x'), pg_temp.bundle('r'), pg_temp.secret('c')) $$,
  '42501', null, 'a used replacement secret cannot authorize another change');
select is(public.chat_key_backup(), jsonb_build_object('keys',pg_temp.bundle('r'),'backup',pg_temp.backup()),
  'rotation leaves the new backup without exposing its verifier');
select pg_temp.login('b1');
select set_config('test.roster', public.chat_key_roster(pg_temp.ch('private'))::text, true);
select is(current_setting('test.roster')::jsonb, jsonb_build_object(
  pg_temp.ident('b1'),pg_temp.bundle('b'),pg_temp.ident('c1'),pg_temp.bundle('r')),
  'only picked members’ current public keys, no backup or unrelated admin');
select throws_ok($$ select pg_temp.send('01', current_setting('test.unenrolled_roster')::jsonb) $$,
  'P7502', null, 'registering a missing member invalidates the previously observed roster');
select throws_ok($$ select pg_temp.send('01', current_setting('test.old_roster')::jsonb) $$,
  'P7502', null, 'reject a stale key');
select throws_ok($$ select pg_temp.send('01', current_setting('test.roster')::jsonb - pg_temp.ident('c1')::text) $$,
  'P7502', null, 'reject a partial roster');
select public.set_channel_access(pg_temp.ch('private'), array[pg_temp.ident('b1')]);
select throws_ok($$ select pg_temp.send('01', current_setting('test.roster')::jsonb) $$,
  'P7502', null, 'reject an extra recipient after removal');
select public.set_channel_access(pg_temp.ch('private'), array[pg_temp.ident('c1')]);
select throws_ok($$ select public.send_sealed_message(pg_temp.ch('private'),pg_temp.ident('01'),
    'plain text',current_setting('test.roster')::jsonb,clock_timestamp()+interval '1 minute') $$,
  '22023', null, 'reject a non-JWS message');
select throws_ok($$ select public.send_sealed_message(pg_temp.ch('private'),pg_temp.ident('01'),
    repeat('a',524289),current_setting('test.roster')::jsonb,clock_timestamp()+interval '1 minute') $$,
  '22023', null, 'reject an oversized envelope');

select throws_ok($$ insert into storage.objects (bucket_id, name) values ('chat-sealed',pg_temp.path('01','c1')) $$,
  '42501', null, 'no uploading in another user’s folder');
select throws_ok($$ insert into storage.objects (bucket_id, name) values ('chat-sealed',pg_temp.path('01','b1',2)) $$,
  '42501', null, 'no third file');
insert into storage.objects (bucket_id, name, owner_id)
values ('chat-sealed',pg_temp.path('01'),pg_temp.ident('b1')::text),
       ('chat-sealed',pg_temp.path('02'),pg_temp.ident('b1')::text);
select is((select count(*) from storage.objects where name = pg_temp.path('01')), 0::bigint,
  'unreferenced uploads cannot be downloaded');
select throws_ok($$ select pg_temp.send('01',current_setting('test.roster')::jsonb,array[pg_temp.path('02')]) $$,
  '22023', null, 'path must belong to this message');
select throws_ok($$ select pg_temp.send('03',current_setting('test.roster')::jsonb,array[pg_temp.path('03')]) $$,
  '22023', null, 'an attachment must exist');
select throws_ok($$ select pg_temp.send('01',current_setting('test.roster')::jsonb,array[null::text]) $$,
  '22023', null, 'reject null path elements');
select pg_temp.send('01',current_setting('test.roster')::jsonb,array[pg_temp.path('01')]);
select is((pg_temp.send('01',current_setting('test.roster')::jsonb,array[pg_temp.path('01')])).id,
  (select id from public.chat_messages where client_id = pg_temp.ident('01')), 'retry returns the same row');
select public.set_channel_access(pg_temp.ch('private'), array[pg_temp.ident('b1')]);
select is((pg_temp.send('01',current_setting('test.roster')::jsonb,array[pg_temp.path('01')])).id,
  (select id from public.chat_messages where client_id = pg_temp.ident('01')),
  'an exact retry after recipient removal recovers the committed message');
select throws_ok($$ select pg_temp.send('04',current_setting('test.roster')::jsonb) $$,
  'P7502', null, 'a new send still requires the current roster');
select throws_ok($$ select public.send_sealed_message(pg_temp.ch('private'),pg_temp.ident('01'),
    'header.changed.signature',current_setting('test.roster')::jsonb,clock_timestamp()+interval '1 minute',
    p_paths => array[pg_temp.path('01')]) $$,
  '42501', null, 'a different envelope is a collision, not a retry');
select throws_ok($$ select pg_temp.send('01',current_setting('test.roster')::jsonb) $$,
  '42501', null, 'retry attachment paths must match exactly');
select pg_temp.login('a1');
select public.set_channel_access(pg_temp.ch('private'), array[pg_temp.ident('c1')]);
select pg_temp.login('c1');
select is((select payload->'sender_sig' from public.chat_messages where client_id = pg_temp.ident('01')),
  pg_temp.bundle('b')->'sig', 'a recipient still sees the original public signing key after the sender leaves');
select pg_temp.login('b1');
select throws_ok($$ select pg_temp.send('01',current_setting('test.roster')::jsonb,array[pg_temp.path('01')]) $$,
  '42501', null, 'a removed sender cannot recover a message by retrying');
select pg_temp.login('a1');
select public.set_channel_access(pg_temp.ch('private'), array[pg_temp.ident('b1'),pg_temp.ident('c1')]);
select pg_temp.login('b1');
select throws_ok($$ select public.send_sealed_message(pg_temp.ch('private'),pg_temp.ident('01'),
    'header.envelope.signature',current_setting('test.roster')::jsonb,now(),p_paths => array[pg_temp.path('01')]) $$,
  'P7501', null, 'an expired retry fails before deduplication');
select ok((select sealed_only from public.chat_channels where id = pg_temp.ch('private')),
  'sealed sends and retries preserve the encryption requirement');
select pg_temp.login('a1');
select throws_ok($$ select public.set_channel_sealed_only(pg_temp.ch('dm'), true) $$,
  '42883', null, 'admins cannot change the encryption policy for direct chats');
select throws_ok($$ select public.set_channel_sealed_only(pg_temp.ch('private'), false) $$,
  '42883', null, 'a private group cannot be downgraded by an admin');
select pg_temp.login('b1');
select throws_ok($$ select public.schedule_message(pg_temp.ch('private'),'new draft',now()+interval '1 hour') $$,
  '42501', null, 'a locked channel refuses plaintext before saving a scheduled draft');
reset role;
select is(public.send_scheduled_messages(now()+interval '2 hours'), 0, 'scheduled plaintext never enters a locked chat');
select pg_temp.login('b1');
select is((select status from public.chat_scheduled_messages where body='legacy draft'), 'failed',
  'the owner can recover a blocked scheduled draft');
select pg_temp.login('c1');
select throws_ok($$ select public.cancel_scheduled_message(current_setting('test.draft')::uuid) $$, 'P0001', null, 'another member cannot remove the draft');
select pg_temp.login('b1');
select set_config('test.replacement',public.schedule_sealed_message(
  pg_temp.ch('private'),pg_temp.ident('56'),'header.replacement.signature',public.chat_key_roster(pg_temp.ch('private')),
  now()+interval '1 hour',p_replace_id=>current_setting('test.draft')::uuid)::text,true);
select is((select count(*) from public.chat_scheduled_messages where body='legacy draft'),0::bigint,
  'rescheduling removes the held plaintext');
select is((select sealed_envelope from public.chat_scheduled_messages where id=current_setting('test.replacement')::uuid),
  'header.replacement.signature','the owner can replace a held legacy schedule with an encrypted one');
select public.cancel_scheduled_message(current_setting('test.replacement')::uuid);
select is((select count(*) from public.chat_scheduled_messages),0::bigint,'the author can remove the replacement');
select ok((select body = 'Encrypted message' and photos = '[]' and cardinality(mentions) = 0
    and payload = jsonb_build_object('sealed','header.envelope.signature','paths',array[pg_temp.path('01')],
        'reply_to',null,'sender_sig',pg_temp.bundle('b')->'sig')
  from public.chat_messages where client_id = pg_temp.ident('01')), 'only the generic body and sealed payload are stored');
select is((select c->'last_message'->>'body' from jsonb_array_elements(public.chat_overview(pg_temp.ident('f0'))) c
           where c->>'slug'='private'), 'Encrypted message', 'overview contains no envelope');
select is((select count(*) from public.search_messages(pg_temp.ident('f0'),'Encrypted')), 0::bigint,
  'search excludes the placeholder');
reset role;
select ok((select d.body like '%Encrypted message%' and d.body not like '%header.envelope.signature%'
           from public.notification_deliveries d join public.chat_messages m on m.id=d.chat_message_id
           where m.client_id=pg_temp.ident('01') and d.user_id=pg_temp.ident('c1')),
  'push shows a generic preview for the encrypted message');

select pg_temp.login('c1');
select public.touch_chat_view(pg_temp.ch('private'));
select pg_temp.login('b1');
select pg_temp.send('55', current_setting('test.roster')::jsonb);
reset role;
-- A push waits while the chat is open. If the member is still looking
-- when the hold ends, the dispatcher must suppress it before issuing tickets.
select ok((select d.status = 'pending' and d.next_attempt_at = now() + interval '40 seconds'
             and d.body like '%Encrypted message%' and d.body not like '%header.envelope.signature%'
           from public.notification_deliveries d join public.chat_messages m on m.id = d.chat_message_id
           where m.client_id = pg_temp.ident('55') and d.user_id = pg_temp.ident('c1')),
  'an encrypted send waits with a generic preview while the recipient is viewing the chat');
update public.notification_deliveries set next_attempt_at = now()
 where user_id = pg_temp.ident('c1') and chat_message_id =
   (select id from public.chat_messages where client_id = pg_temp.ident('55'));
select count(*) from jsonb_array_elements(public.claim_push_deliveries(
  (select decrypted_secret from vault.decrypted_secrets where name = 'push_dispatch_secret')));
select ok((select d.status = 'skipped' and d.last_error = 'read in the app' and d.attempts = 0
           from public.notification_deliveries d join public.chat_messages m on m.id = d.chat_message_id
           where m.client_id = pg_temp.ident('55') and d.user_id = pg_temp.ident('c1')),
  'the dispatcher skips the held encrypted message if the chat is still open');
select pg_temp.login('c1');
select public.touch_chat_view(pg_temp.ch('private'), false);

select pg_temp.login('a1');
select is((select count(*) from storage.objects where name = pg_temp.path('01')), 0::bigint,
  'an unpicked admin cannot download the attachment');
select pg_temp.login('c1');
select is((select count(*) from storage.objects where name = pg_temp.path('01')), 1::bigint,
  'a picked member can download the referenced attachment');
select pg_temp.login('b1');
select throws_ok($$ select public.edit_message((select id from public.chat_messages where client_id=pg_temp.ident('01')), 'x') $$,
  '42501', null, 'cannot edit a sealed message');
select throws_ok($$ select public.send_message(pg_temp.ch('private'),'legacy') $$,
  '42501', null, 'legacy text is blocked');
select throws_ok($$ select public.send_location(pg_temp.ch('private'),1,2) $$,
  '42501', null, 'new plaintext location is blocked');
select throws_ok($$ select public.edit_message((select id from public.chat_messages where client_id=pg_temp.ident('52')), 'x') $$,
  '42501', null, 'legacy edits are blocked in locked groups');
select throws_ok($$ select public.send_big_emoji(pg_temp.ch('private'),'😀',2::smallint) $$,
  '42501', null, 'legacy big emoji are blocked in locked groups');
select throws_ok($$ select public.update_live_location((select id from public.chat_messages
    where client_id=pg_temp.ident('53')), 2, 3) $$, '42501', null, 'old live shares cannot send new plaintext coordinates');
select lives_ok($$ select public.stop_live_location((select id from public.chat_messages
    where client_id=pg_temp.ident('53'))) $$, 'an ongoing live share can stop in a locked group');
select throws_ok($$ select public.update_live_location((select id from public.chat_messages
    where client_id=pg_temp.ident('53')), 2, 3) $$, 'P0001', null, 'a stopped live share cannot resume');
select throws_ok($$ insert into storage.objects (bucket_id,name) values ('chat-photos',
   pg_temp.ident('f0') || '/' || pg_temp.ch('private') || '/' || pg_temp.ident('b1') || '/a.webp') $$,
  '42501', null, 'legacy photo upload is blocked');
select pg_temp.login('a1');
select throws_ok($$ update public.chat_channels set sealed_only=false where id=pg_temp.ch('private') $$,
  '42501', null, 'a club admin cannot turn off encryption');
select pg_temp.login('b1');
select throws_ok($$ select public.send_message(pg_temp.ch('private'),'legacy') $$,
  '42501', null, 'the channel stays protected after a failed downgrade');
select throws_ok($$ select public.edit_message((select id from public.chat_messages where client_id=pg_temp.ident('01')), 'x') $$,
  '42501', null, 'existing encrypted messages still cannot be edited in plaintext');
select public.delete_message((select id from public.chat_messages where client_id=pg_temp.ident('01')));
select ok((select payload = '{}' and body = '' and deleted_at is not null from public.chat_messages
           where client_id = pg_temp.ident('01')), 'deletion removes the envelope and paths');
select throws_ok($$ select pg_temp.send('01',current_setting('test.roster')::jsonb,array[pg_temp.path('01')]) $$,
  'P7504', null, 'a retry of a soft-deleted message stops permanently');
select is((select count(*) from storage.objects where name = pg_temp.path('01')), 0::bigint,
  'a tombstone immediately revokes storage access');
select throws_ok($$ select public.send_message_before(clock_timestamp()+interval '1 minute',pg_temp.ch('private'),'x') $$,
  '42501', null, 'deleting a sealed message cannot reopen legacy sending');
select pg_temp.send('02',current_setting('test.roster')::jsonb,array[pg_temp.path('02')],60);
reset role;
update public.chat_messages set expires_at = now() - interval '1 minute' where client_id = pg_temp.ident('02');
select pg_temp.login('c1');
select is((select count(*) from storage.objects where name = pg_temp.path('02')), 0::bigint,
  'expired attachment access stops before cron deletes the message');
reset role;
select public.expire_timed_messages();
select is((select count(*) from public.storage_cleanup where bucket = 'chat-sealed'
           and name in (pg_temp.path('01'),pg_temp.path('02'))), 2::bigint,
  'soft deletion and hard expiry both queue file cleanup');
-- Pending legacy senders can still read direct chat history.
select pg_temp.login('d1');
select public.chat_key_set(pg_temp.bundle('d'), pg_temp.backup(), pg_temp.verifier('d'));
select pg_temp.login('b1');
select throws_ok($$ select public.send_sealed_message(pg_temp.ch('dm'),pg_temp.ident('10'),
    'header.envelope.signature',public.chat_key_roster(pg_temp.ch('dm')),clock_timestamp()+interval '1 minute') $$,
  '42501', null, 'client ID collision cannot turn a plaintext message into a sealed message');
select set_config('test.reply_id',(select id::text from public.chat_messages where client_id=pg_temp.ident('10')),true);
select public.send_sealed_message(pg_temp.ch('dm'),pg_temp.ident('12'),'header.envelope.signature',
    public.chat_key_roster(pg_temp.ch('dm')),clock_timestamp()+interval '1 minute',
    p_reply_to => current_setting('test.reply_id')::uuid);
select is((select body from public.chat_messages where client_id=pg_temp.ident('10')), 'legacy history',
  'upgrading preserves history');
select throws_ok($$ update public.chat_channels set sealed_only=false where id=pg_temp.ch('dm') $$,
  '42501', null, 'clients cannot unset the flag');

reset role;
delete from public.chat_messages where client_id=pg_temp.ident('10');
select ok((select reply_to is null and payload->>'reply_to' = current_setting('test.reply_id')
           from public.chat_messages where client_id=pg_temp.ident('12')),
  'hard deletion nulls the FK while preserving the original signed reply context');
insert into storage.objects (bucket_id, name, created_at)
  values ('chat-sealed',pg_temp.path('60'),now()-interval '2 days');
select public.run_cleanup();
select ok(exists(select 1 from public.storage_cleanup where bucket='chat-sealed' and name=pg_temp.path('60')),
  'abandoned encrypted uploads enter daily cleanup');

select pg_temp.login('b1');
select throws_ok($$ select public.send_message(pg_temp.ch('general'), 'legacy') $$,
  '42501',null,'every group rejects plaintext');
select throws_ok($$ select public.send_message(pg_temp.ch('dm'), 'legacy') $$,
  '42501',null,'direct chats also reject plaintext');

-- A turn change deletes prior Meet posts and their sealed attachments. A
-- newer post in the same chat and its upload must survive.
select pg_temp.login('b1');
insert into storage.objects (bucket_id, name) values
  ('chat-sealed', pg_temp.path('61', p_slug => 'weekly')),
  ('chat-sealed', pg_temp.path('62', p_slug => 'weekly'));
select public.send_sealed_message(pg_temp.ch('weekly'), pg_temp.ident('61'), 'header.envelope.signature',
  public.chat_key_roster(pg_temp.ch('weekly')), clock_timestamp() + interval '1 minute',
  p_paths => array[pg_temp.path('61', p_slug => 'weekly')]);
select public.send_sealed_message(pg_temp.ch('weekly'), pg_temp.ident('62'), 'header.envelope.signature',
  public.chat_key_roster(pg_temp.ch('weekly')), clock_timestamp() + interval '1 minute',
  p_paths => array[pg_temp.path('62', p_slug => 'weekly')]);
reset role;
update public.chat_messages set created_at = now() - interval '8 days' where client_id = pg_temp.ident('61');
select public.ensure_turn(pg_temp.ident('f0'), (now() at time zone 'Europe/Vilnius')::date);
select is(public.run_turn_clears(pg_temp.ident('f0')), 1, 'a new turn removes the earlier encrypted Meet message');
select ok(exists (
  select 1 from public.storage_cleanup where bucket = 'chat-sealed' and name = pg_temp.path('61', p_slug => 'weekly')
), 'the earlier attachment is queued for cleanup');
select ok(exists (select 1 from public.chat_messages where client_id = pg_temp.ident('62'))
  and not exists (
    select 1 from public.storage_cleanup where bucket = 'chat-sealed' and name = pg_temp.path('62', p_slug => 'weekly')
  ), 'the current turn keeps its encrypted message and attachment');
select pg_temp.login('b1');
select throws_ok($$ select public.send_sealed_message(pg_temp.ch('weekly'), pg_temp.ident('61'),
    'header.envelope.signature', public.chat_key_roster(pg_temp.ch('weekly')), clock_timestamp() + interval '1 minute',
    p_paths => array[pg_temp.path('61', p_slug => 'weekly')]) $$,
  'P7504', null, 'a retry cannot restore a message or attachment cleared at the turn boundary');

select pg_temp.login('a1');
select public.chat_key_set(pg_temp.bundle('a'), pg_temp.backup(), pg_temp.verifier('a'));
insert into storage.objects (bucket_id, name) values
  ('chat-sealed', pg_temp.path('63', 'a1', p_slug => 'announcements')),
  ('chat-sealed', pg_temp.path('64', 'a1', p_slug => 'announcements'));
select public.send_sealed_message(pg_temp.ch('announcements'), pg_temp.ident('63'), 'header.envelope.signature',
  public.chat_key_roster(pg_temp.ch('announcements')), clock_timestamp() + interval '1 minute',
  p_paths => array[pg_temp.path('63', 'a1', p_slug => 'announcements')]);
select public.send_sealed_message(pg_temp.ch('announcements'), pg_temp.ident('64'), 'header.envelope.signature',
  public.chat_key_roster(pg_temp.ch('announcements')), clock_timestamp() + interval '1 minute',
  p_paths => array[pg_temp.path('64', 'a1', p_slug => 'announcements')]);
select set_config('test.announcement_reply_to', (select id::text from public.chat_messages
  where client_id = pg_temp.ident('63')), true);
select public.send_sealed_message(pg_temp.ch('announcements'), pg_temp.ident('65'), 'header.envelope.signature',
  public.chat_key_roster(pg_temp.ch('announcements')), clock_timestamp() + interval '1 minute',
  p_reply_to => current_setting('test.announcement_reply_to')::uuid);
select public.send_sealed_message(pg_temp.ch('announcements'), pg_temp.ident('66'), 'header.envelope.signature',
  public.chat_key_roster(pg_temp.ch('announcements')), clock_timestamp() + interval '1 minute');
select is(public.clear_channel(pg_temp.ch('announcements')), 4, 'an admin can clear encrypted Announcements');
select ok((select sealed_only from public.chat_channels where id = pg_temp.ch('announcements')),
  'clearing Announcements preserves its encryption requirement');
select throws_ok($$ select public.send_sealed_message(pg_temp.ch('announcements'), pg_temp.ident('65'),
    'header.envelope.signature', public.chat_key_roster(pg_temp.ch('announcements')), clock_timestamp() + interval '1 minute',
    p_reply_to => current_setting('test.announcement_reply_to')::uuid) $$,
  'P7504', null, 'a retry of a cleared reply stops even when its target was also cleared');
select throws_ok($$ select public.send_sealed_message(pg_temp.ch('announcements'), pg_temp.ident('66'),
    'header.envelope.signature', public.chat_key_roster(pg_temp.ch('announcements')), clock_timestamp() + interval '1 minute') $$,
  'P7504', null, 'a retry of a cleared text without attachments stops permanently');
select is((select count(*) from public.chat_messages where channel_id = pg_temp.ch('announcements')), 0::bigint,
  'retries leave Announcements empty');
reset role;
select is((select count(*) from public.storage_cleanup where bucket = 'chat-sealed' and name in
    (pg_temp.path('63', 'a1', p_slug => 'announcements'), pg_temp.path('64', 'a1', p_slug => 'announcements'))),
  2::bigint, 'bulk deletion queues both encrypted Announcement attachments');
select ok(exists (select 1 from chat_private.accepted_sealed_sends where client_id = pg_temp.ident('66')),
  'the acceptance record outlives the cleared message');
update chat_private.accepted_sealed_sends set accepted_at = now() - interval '4 days' where client_id = pg_temp.ident('66');
select public.run_cleanup();
select ok(not exists (select 1 from chat_private.accepted_sealed_sends where client_id = pg_temp.ident('66'))
  and exists (select 1 from chat_private.accepted_sealed_sends where client_id = pg_temp.ident('65')),
  'cleanup removes only acceptance records older than three days');

select * from finish();
rollback;
