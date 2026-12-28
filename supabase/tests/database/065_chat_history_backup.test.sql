-- Backfilling encrypted chat history. Signatures are opaque fixtures here.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select plan(47);

create function pg_temp.ident(suffix text) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-0000000065' || suffix)::uuid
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
create function pg_temp.enable(seed text) returns void language sql as $$
  select public.chat_history_enable(pg_temp.bundle(seed), 'credential' || seed, pg_temp.backup(),
    'signed.consent.' || repeat(seed,86), pg_temp.backup(), repeat(seed,43))
$$;
create function pg_temp.put(seed text, item jsonb) returns text[] language sql as $$
  select public.chat_history_put(jsonb_build_array(item), pg_temp.bundle(seed),
    encode(extensions.digest('ganggang-history-write-v1:' || repeat(seed,43), 'sha256'),'hex'))
$$;
create function pg_temp.entry(msg uuid) returns jsonb language sql as $$
  select jsonb_build_object('id',msg,'digest',m->>'digest',
    'wrapped','header.key.abcdefghijklmnop.ciphertext.abcdefghijklmnopqrstuv')
  from jsonb_array_elements(public.chat_history_missing()) m where m->>'id'=msg::text
$$;
create function pg_temp.read_entry(item jsonb) returns text language sql as $$
  select public.chat_history_get((item->>'id')::uuid,item->>'digest')
$$;
create function pg_temp.room() returns uuid language sql as $$
  select current_setting('test.room')::uuid
$$;
create function pg_temp.envelope(body text, recipients text[], inline text default null)
returns text language sql as $$
  select 'header.' || translate(encode(convert_to(jsonb_build_object(
    'body',body, 'boxes',jsonb_build_object('recipients', (select jsonb_agg(
      jsonb_build_object('header',jsonb_build_object('user',pg_temp.ident(u)))) from unnest(recipients) u)),
    'history',case when inline is null then '{}'::jsonb else jsonb_build_object(pg_temp.ident(inline),'wrapped') end
  )::text,'UTF8'),'base64'), E'+/=\n','-_') || '.signature'
$$;
create function pg_temp.send(envelope text, room uuid default pg_temp.room(),
                             timer integer default null, live integer default null)
returns uuid language sql as $$
  select (public.send_sealed_message(room,gen_random_uuid(),envelope,public.chat_key_roster(room),
    clock_timestamp() + interval '1 minute',p_expires_in=>timer,p_live_minutes=>live)).id
$$;

insert into auth.users (id,email) select pg_temp.ident(x), x||'@history.test' from unnest(array['a1','b1','c1']) x;
insert into public.clubs (id,name) values (pg_temp.ident('f0'),'History club');
insert into public.club_settings (club_id) values (pg_temp.ident('f0'));
insert into public.club_members (club_id,user_id,role,status) values
  (pg_temp.ident('f0'),pg_temp.ident('a1'),'member','active'),
  (pg_temp.ident('f0'),pg_temp.ident('b1'),'member','active'),
  (pg_temp.ident('f0'),pg_temp.ident('c1'),'admin','active');
select pg_temp.login('c1');
select public.chat_key_set(pg_temp.bundle('c'),pg_temp.backup(),pg_temp.verifier('c'));
select pg_temp.enable('c');
select pg_temp.login('b1');
select public.chat_key_set(pg_temp.bundle('b'),pg_temp.backup(),pg_temp.verifier('b'));
select pg_temp.login('a1');
select public.chat_key_set(pg_temp.bundle('a'),pg_temp.backup(),pg_temp.verifier('a'));
select set_config('test.room',(public.create_channel(pg_temp.ident('f0'),'Private','',array[pg_temp.ident('b1')])).id::text,true);
select set_config('test.dm',(public.open_direct_chat(pg_temp.ident('f0'),pg_temp.ident('b1'))).id::text,true);
select set_config('test.first',pg_temp.send(pg_temp.envelope('one',array['a1','b1','c1']))::text,true);
select set_config('test.second',pg_temp.send(pg_temp.envelope('two',array['a1','b1']),
  current_setting('test.dm')::uuid)::text,true);
select pg_temp.send(pg_temp.envelope('third',array['a1','b1'],'a1'));
select pg_temp.send(pg_temp.envelope('four',array['b1']));
select pg_temp.send(pg_temp.envelope('five',array['a1','b1']), timer=>60);
select pg_temp.send(pg_temp.envelope('six',array['a1','b1']), live=>15);
select pg_temp.send('header.opaque.signature');
select set_config('test.path',pg_temp.room() || '/' || auth.uid() || '/' || pg_temp.ident('02') || '/0.bin',true);
insert into storage.objects (bucket_id,name,owner_id)
  values ('chat-sealed',current_setting('test.path'),auth.uid()::text);
select public.send_sealed_message(pg_temp.room(),pg_temp.ident('02'),pg_temp.envelope('seven',array['a1','b1']),
  public.chat_key_roster(pg_temp.room()),clock_timestamp()+interval '1 minute',
  p_paths=>array[current_setting('test.path')],p_view_once=>true,p_visual=>true);

select throws_ok($$ select * from chat_private.history_backups $$,'42501',null,'passkey records are private');
select throws_ok($$ select * from chat_private.history_entries $$,'42501',null,'archive records are private');
select is(public.chat_history_status(),null::jsonb,'existing accounts start without backup');
select throws_ok($$ select public.chat_history_missing() $$,'42501',null,'backfill requires opt-in');
select throws_ok($$ select pg_temp.enable('b') $$,'P7503',null,'enrollment requires the current identity');
select throws_ok($$ select public.chat_history_enable(pg_temp.bundle('a'),'credential',pg_temp.backup(),
  'signed.consent.'||repeat('a',86),pg_temp.backup(),repeat('b',43)) $$,'42501',null,'setup needs the identity proof');
select pg_temp.enable('a');
select lives_ok($$ select pg_temp.enable('a') $$,'identical setup is idempotent');
select throws_ok($$ select public.chat_history_missing(null,101) $$,'22023',null,'pages are bounded');
select is(jsonb_array_length(public.chat_history_missing()),2,
  'only addressed messages without inline backup, timer, live share or hidden-photo policy are returned');
select is(public.chat_history_missing(null,1)->0,public.chat_history_missing()->0,'first page matches the full page');
select is(public.chat_history_missing((public.chat_history_missing()->0->>'id')::uuid,1)->0,
  public.chat_history_missing()->1,'exclusive cursor advances without skipping or duplicating a message');
select set_config('test.first_entry',pg_temp.entry(current_setting('test.first')::uuid)::text,true);
select set_config('test.second_entry',pg_temp.entry(current_setting('test.second')::uuid)::text,true);
select throws_ok($$ select pg_temp.put('a',current_setting('test.first_entry')::jsonb || '{"plaintext":"never"}') $$,
  '22023',null,'a batch item cannot contain an extra plaintext field');
select throws_ok($$ select public.chat_history_put('[]',pg_temp.bundle('a'),repeat('0',64)) $$,
  '42501',null,'a session alone cannot upload new wrapped keys');
select is(pg_temp.put('a',current_setting('test.first_entry')::jsonb),
  array[current_setting('test.first_entry')::jsonb->>'digest'],'an ordinary group message can be backfilled');
select is(pg_temp.put('a',current_setting('test.second_entry')::jsonb),
  array[current_setting('test.second_entry')::jsonb->>'digest'],'an unexpired direct message can be backfilled');
select is(public.chat_history_missing(),'[]'::jsonb,'successfully archived messages disappear from the work list');
select is(pg_temp.read_entry(current_setting('test.first_entry')::jsonb),
  current_setting('test.first_entry')::jsonb->>'wrapped','a member can read their own wrapped key');
select pg_temp.login('c1');
select is(public.chat_history_missing(),'[]'::jsonb,'unpicked admin is ineligible even if listed in the envelope');
select is(pg_temp.put('c',current_setting('test.first_entry')::jsonb),'{}'::text[],'unpicked admin cannot archive a group message');
select pg_temp.login('b1');
select is(public.chat_history_status(),null::jsonb,'no other account can read enrollment status');
select is(pg_temp.read_entry(current_setting('test.first_entry')::jsonb),null::text,'a fellow member cannot fetch another wrapper');
select pg_temp.enable('b');
select is(jsonb_array_length(public.chat_history_missing()),4,'inline and backfill exclusions are per-recipient');
select pg_temp.put('b',current_setting('test.first_entry')::jsonb);
select pg_temp.login('a1');
select public.set_channel_access(pg_temp.room(),array[pg_temp.ident('a1')]);
select pg_temp.login('b1');
select is(pg_temp.read_entry(current_setting('test.first_entry')::jsonb),null::text,'removed members cannot restore a group message');
select is(pg_temp.put('b',current_setting('test.first_entry')::jsonb),'{}'::text[],'removed members cannot upload group keys');
reset role;
update public.chat_messages set created_at=now()-interval '25 hours' where id=current_setting('test.second')::uuid;
select pg_temp.login('b1');
select is(public.chat_history_missing(),'[]'::jsonb,'an old direct message is excluded before cleanup runs');
select pg_temp.login('a1');
select is(pg_temp.read_entry(current_setting('test.second_entry')::jsonb),null::text,'the direct-message deadline blocks restore');
select is(pg_temp.put('a',current_setting('test.second_entry')::jsonb),'{}'::text[],'the direct-message deadline blocks upload');
select public.revise_sealed_message(current_setting('test.first')::uuid,0,pg_temp.envelope('edit',array['a1']),
  public.chat_key_roster(pg_temp.room()));
select is(pg_temp.read_entry(current_setting('test.first_entry')::jsonb),null::text,'edits purge previous wrappers');
select is(pg_temp.put('a',current_setting('test.first_entry')::jsonb),'{}'::text[],'late uploads cannot restore a prior version');
select set_config('test.edited',pg_temp.entry(current_setting('test.first')::uuid)::text,true);
select pg_temp.put('a',current_setting('test.edited')::jsonb);
select public.delete_message(current_setting('test.first')::uuid);
select is(pg_temp.read_entry(current_setting('test.edited')::jsonb),null::text,'deleted messages cannot be restored');
reset role;
select is((select count(*) from chat_private.history_entries where message_id=current_setting('test.first')::uuid),
  0::bigint,'edits and soft deletion physically remove old entries for every recipient');
delete from public.chat_messages where id=current_setting('test.second')::uuid;
select is((select count(*) from chat_private.history_entries where message_id=current_setting('test.second')::uuid),
  0::bigint,'hard deletion cascades to backfill keys');

-- Inline wrappers are visible through normal message reads. Exercise RLS as
-- the original recipient, independently of the backfill functions above.
select pg_temp.login('a1');
select public.set_channel_access(pg_temp.room(),array[pg_temp.ident('c1'),pg_temp.ident('b1')]);
select set_config('test.inline',pg_temp.send(pg_temp.envelope('inline',array['a1','c1'],'c1'))::text,true);
select public.revise_sealed_message(current_setting('test.inline')::uuid,0,
  pg_temp.envelope('updated',array['a1','c1'],'c1'),public.chat_key_roster(pg_temp.room()));
select pg_temp.login('c1');
select is((select count(*) from public.chat_messages where id=current_setting('test.inline')::uuid),
  1::bigint,'a picked admin sees the signed message with their inline recovery box');
select is((select count(*) from public.chat_message_edits where message_id=current_setting('test.inline')::uuid),
  1::bigint,'a current recipient sees the encrypted edit history');
select pg_temp.login('a1');
select public.set_channel_access(pg_temp.room(),array[pg_temp.ident('b1')]);
select pg_temp.login('c1');
select ok(public.can_manage_channel(pg_temp.room()),'the unpicked admin still manages the private channel');
select is((select count(*) from public.chat_messages where id=current_setting('test.inline')::uuid),
  0::bigint,'a previously picked admin cannot retrieve the inline archive');
select is((select count(*) from public.chat_message_edits where message_id=current_setting('test.inline')::uuid),
  0::bigint,'an unpicked admin cannot retrieve an earlier signed version');
select throws_ok($$ select public.chat_key_roster(pg_temp.room()) $$,'42501',null,'the roster follows the same selection');
select pg_temp.login('a1');
select set_config('test.timed',pg_temp.send(pg_temp.envelope('timed',array['a1','b1'],'b1'),timer=>60)::text,true);
select set_config('test.live',pg_temp.send(pg_temp.envelope('live',array['a1','b1']),live=>15)::text,true);
select set_config('test.dm_inline',pg_temp.send(pg_temp.envelope('direct',array['a1','b1'],'b1'),
  current_setting('test.dm')::uuid)::text,true);
select set_config('test.client',(select client_id::text from public.chat_messages
  where id=current_setting('test.dm_inline')::uuid),true);
select pg_temp.login('b1');
select is((select count(*) from public.chat_messages where id in
  (current_setting('test.timed')::uuid,current_setting('test.dm_inline')::uuid)),2::bigint,
  'ordinary reads can still deliver unexpired timed and direct messages');
reset role;
insert into public.push_subscriptions (id,user_id,endpoint,p256dh,auth)
  values (pg_temp.ident('d1'),pg_temp.ident('b1'),'https://push.example/history','key','auth');
-- Two otherwise identical preview tickets independent of queue coalescing.
select set_config('test.preview',repeat('a',48)||'.'||pg_temp.ident('d1'),true);
insert into public.push_action_tokens (token_hash,user_id,action,target_id,expires_at)
  select encode(extensions.digest(repeat(x,48)||'.'||pg_temp.ident('d1'),'sha256'),'hex'),
    pg_temp.ident('b1'),'preview',current_setting('test.dm_inline')::uuid,now()+interval '2 minutes'
  from unnest(array['a','b']) x;
select is(public.claim_chat_preview(repeat('b',48)||'.'||pg_temp.ident('d1'))->>'id',
  current_setting('test.dm_inline'),'a preview ticket works before direct-message expiry');
update public.chat_messages set created_at=now()-interval '25 hours' where id=current_setting('test.dm_inline')::uuid;
update public.chat_messages set expires_at=now()-interval '1 second' where id=current_setting('test.timed')::uuid;
select is(public.claim_chat_preview(current_setting('test.preview')),null::jsonb,'an outstanding ticket respects direct retention');
select pg_temp.login('b1');
select is((select count(*) from public.chat_messages where id in
  (current_setting('test.timed')::uuid,current_setting('test.dm_inline')::uuid)),0::bigint,
  'a direct query cannot return expired envelopes before the cleanup job');
select pg_temp.login('a1');
select throws_ok($$ select public.send_message(pg_temp.room(),'retry',current_setting('test.client')::uuid) $$,
  '42501',null,'a different channel and matching retry ID cannot retrieve a stale DM');
select throws_ok($$ select public.send_location(pg_temp.room(),0,0,p_client_id=>current_setting('test.client')::uuid) $$,
  '42501',null,'a location retry cannot retrieve a stale DM');
select throws_ok($$ select public.revise_sealed_message(current_setting('test.dm_inline')::uuid,0,
  'signed.changed.body',public.chat_key_roster(current_setting('test.dm')::uuid)) $$,
  '42501',null,'editing cannot revive an expired direct message');
reset role;
update public.chat_channels set expires_at=now()-interval '1 second' where id=pg_temp.room();
select pg_temp.login('a1');
select is((select count(*) from public.chat_messages where id=current_setting('test.inline')::uuid),
  0::bigint,'channel expiry applies to the author before physical deletion');
select throws_ok($$ select public.stop_live_location(current_setting('test.live')::uuid) $$,
  '42501',null,'a stopped location cannot return expired channel contents');
select * from finish();
rollback;
