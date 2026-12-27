-- Exercise the production defaults, including 8.6's hidden-photo storage rules.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select plan(29);

create function pg_temp.ident(suffix text) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-0000000064' || suffix)::uuid
$$;
create function pg_temp.login(suffix text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', pg_temp.ident(suffix), 'role','authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.general() returns uuid language sql as $$
  select id from public.chat_channels where club_id=pg_temp.ident('c1') and slug='general'
$$;
create function pg_temp.path(client text) returns text language sql as $$
  select pg_temp.general() || '/' || pg_temp.ident('b1') || '/' || pg_temp.ident(client) || '/0.bin'
$$;
create function pg_temp.photo(client text, hidden boolean default false, wrapped boolean default false)
returns public.chat_messages language sql as $$
  select public.send_sealed_message(pg_temp.general(), pg_temp.ident(client), 'signed.opaque.photo',
    public.chat_key_roster(pg_temp.general()), clock_timestamp() + interval '1 minute',
    p_paths => array[pg_temp.path(client)], p_view_once => hidden, p_gift => wrapped, p_visual => true)
$$;
create function pg_temp.message(client text) returns uuid language sql as $$
  select id from public.chat_messages where client_id=pg_temp.ident(client)
$$;

insert into auth.users (id,email) select pg_temp.ident(x), x||'@automatic.test' from unnest(array['a1','b1']) x;
insert into public.clubs (id,name) values (pg_temp.ident('c1'),'Automatic encrypted chat');
insert into public.club_settings (club_id) values (pg_temp.ident('c1'));
insert into public.club_members (club_id,user_id,role,status) values
  (pg_temp.ident('c1'), pg_temp.ident('a1'),'admin','active'),
  (pg_temp.ident('c1'), pg_temp.ident('b1'),'member','active');
insert into public.push_subscriptions (id,user_id,endpoint,p256dh,auth)
  values (pg_temp.ident('d1'),pg_temp.ident('a1'),'https://push.example/automatic','key','auth');
insert into public.points_ledger (club_id,user_id,kind,delta,points,source,reason)
  values (pg_temp.ident('c1'),pg_temp.ident('a1'),'attended',1,10,'admin','test');

select pg_temp.login('a1');
select ok((select bool_and(sealed_only) from public.chat_channels where club_id=pg_temp.ident('c1')),
  'all built-in channels require encrypted messages before anybody registers');
select ok((public.open_direct_chat(pg_temp.ident('c1'),pg_temp.ident('b1'))).sealed_only,
  'a new direct chat is protected before key registration');
select ok((public.create_channel(pg_temp.ident('c1'),'New group','')).sealed_only,
  'a new group is protected without visiting chat settings');
select throws_ok($$ select public.send_message(pg_temp.general(),'plain') $$,
  '42501','Encrypted messages required','admin cannot post unencrypted text');
select throws_ok($$ select public.send_message_before(now()+interval '1 minute',pg_temp.general(),'plain') $$,
  '42501','Encrypted messages required','legacy outbox cannot post unencrypted text');
select throws_ok($$ select public.schedule_message(pg_temp.general(),'plain',now()+interval '2 hours') $$,
  '42501','Encrypted messages required','no new unencrypted schedule');
select throws_ok($$ select public.set_channel_sealed_only(pg_temp.general(),false) $$,
  '42883',null,'no admin downgrade RPC');
select pg_temp.login('b1');
select public.chat_key_set(jsonb_build_object(
    'enc', jsonb_build_object('kty','EC','crv','P-256','x',repeat('x',43),'y',repeat('y',43)),
    'sig', jsonb_build_object('kty','EC','crv','P-256','x',repeat('x',43),'y',repeat('z',43))),
  'header..abcdefghijklmnop.ciphertext.abcdefghijklmnopqrstuv',repeat('b',64));
insert into storage.objects (bucket_id,name,owner_id)
  select 'chat-sealed',pg_temp.path(x),pg_temp.ident('b1')::text from unnest(array['01','02','03','04']) x;
select throws_ok($$ select pg_temp.photo('01',true,true) $$,'22023',null,
  'a hidden message cannot also be a normal gift');
select throws_ok($$ select public.send_sealed_message(pg_temp.general(),pg_temp.ident('01'),
  'signed.opaque.photo',public.chat_key_roster(pg_temp.general()),now()+interval '1 minute',
  p_view_once => true, p_visual => true) $$,'22023',null,'a hidden message needs an attachment');
select pg_temp.photo('01',true);
select ok((select view_once and not gift and expires_at > now()+interval '6 days'
  and photos='[]' and body='Encrypted message' and payload->>'sealed'='signed.opaque.photo'
  from public.chat_messages where id=pg_temp.message('01')), 'hidden file stays encrypted and expires after seven days');
select throws_ok($$ select pg_temp.photo('01',false) $$,'42501',null,'a retry cannot remove the hidden flag');
select ok(public.can_access_chat_sealed(pg_temp.path('01'),false),'sender sees own encrypted upload');
select pg_temp.login('a1');
select is((select count(*) from storage.objects where name=pg_temp.path('01')),0::bigint,
  'even an admin cannot read a hidden encrypted file before opening it');
select is(public.open_hidden_photo(pg_temp.message('01')), '[]'::jsonb,
  'opening grants access without returning any plaintext metadata');
select is((select count(*) from storage.objects where name=pg_temp.path('01')),1::bigint,
  'opening permits a download');
select throws_ok($$ select public.open_hidden_photo(pg_temp.message('01')) $$,
  'P0001','You already opened this photo','cannot reopen a sealed photo');
select ok((select expires_at <= now()+interval '1 minute' from public.chat_messages where id=pg_temp.message('01')),
  'opening by the last recipient shortens the expiry');
reset role;
update public.chat_hidden_views set opened_at=now()-interval '3 minutes' where message_id=pg_temp.message('01');
select pg_temp.login('a1');
select is((select count(*) from storage.objects where name=pg_temp.path('01')),0::bigint,
  'the window closes even if the message remains visible');
select pg_temp.login('b1');
select ok((pg_temp.photo('02',false,true)).gift,'the sender can wrap a sealed photo');
reset role;
select is((select chat_private.issue_preview(d,pg_temp.ident('d1')) from public.notification_deliveries d
  where d.chat_message_id=pg_temp.message('02')),null::jsonb,'wrapped captions do not get preview tickets');
select pg_temp.login('b1');
select lives_ok($$ select public.set_message_gift(pg_temp.message('02'),false) $$,
  'sender can unwrap without changing the existing envelope');
reset role;
select set_config('test.wrapped_ticket',(select chat_private.issue_preview(d,pg_temp.ident('d1'))->>'token'
  from public.notification_deliveries d where d.chat_message_id=pg_temp.message('02')),true);
select ok(current_setting('test.wrapped_ticket') <> '', 'unwrapped captions can get a preview ticket');
select pg_temp.login('a1');
select public.set_message_gift(pg_temp.message('02'),true);
reset role;
select is(public.claim_chat_preview(current_setting('test.wrapped_ticket')),null::jsonb,
  'an earlier ticket cannot reveal a caption after rewrapping');
select pg_temp.login('a1');
select public.set_member_gift_photos(pg_temp.ident('c1'),pg_temp.ident('b1'),true);
select pg_temp.login('b1');
select ok((pg_temp.photo('03')).gift,'the club gift preference applies to encrypted channel photos');
select ok(not (public.send_sealed_message(pg_temp.general(),pg_temp.ident('04'),'signed.opaque.voice',
  public.chat_key_roster(pg_temp.general()),now()+interval '1 minute',p_paths=>array[pg_temp.path('04')])).gift,
  'voice attachments are never automatically wrapped');
select public.send_sealed_message(pg_temp.general(),pg_temp.ident('05'),'signed.opaque.text',
  public.chat_key_roster(pg_temp.general()),now()+interval '1 minute');
select pg_temp.login('a1');
select throws_ok($$ select public.edit_message(pg_temp.message('05'),'other text') $$,
  '42501',null,'the paid edit feature cannot replace an encrypted message');
reset role;
select is((select count(*) from public.points_ledger where club_id=pg_temp.ident('c1') and kind='edit'),
  0::bigint,'blocked edits never cost points');
select is((select count(*) from public.chat_message_edits where message_id=pg_temp.message('05')),
  0::bigint,'blocked edits leave no history row');
select is((select payload->>'sealed' from public.chat_messages where id=pg_temp.message('05')),
  'signed.opaque.text','the original envelope survives');
select * from finish();
rollback;
