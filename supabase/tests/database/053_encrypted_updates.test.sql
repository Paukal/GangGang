-- Server-side authorization and routing. Compact JOSE fixtures are opaque here.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select plan(22);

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

select pg_temp.login('a1');
select public.set_channel_sealed_only(pg_temp.ch('general'),true);
select public.chat_key_set(pg_temp.bundle('a'),pg_temp.backup(),pg_temp.verifier('a'));
select pg_temp.login('b1');
select public.chat_key_set(pg_temp.bundle('b'),pg_temp.backup(),pg_temp.verifier('b'));

create function pg_temp.post(client text, minutes int default null) returns public.chat_messages language sql as $$
  select public.send_sealed_message(pg_temp.ch('general'),pg_temp.ident(client),
    'signed.first.version',public.chat_key_roster(pg_temp.ch('general')),clock_timestamp()+interval '1 minute',
    p_mentions=>array[pg_temp.ident('a1')],p_live_minutes=>minutes)
$$;
create function pg_temp.revise(client text, version int, live boolean default false) returns public.chat_messages language sql as $$
  select public.revise_sealed_message((select id from public.chat_messages where client_id=pg_temp.ident(client)),
    version,'signed.next.version',public.chat_key_roster(pg_temp.ch('general')),live)
$$;
select is((pg_temp.post('01')).mentions,array[pg_temp.ident('a1')],'target the chosen mention');
select pg_temp.login('a1');
select ok(exists(select from public.notifications where user_id=pg_temp.ident('a1') and category='mention'
  and body='Encrypted message'), 'the mention text stays generic');
select throws_ok($$ select pg_temp.revise('01',0) $$,'42501',null,'another reader cannot edit');
select pg_temp.login('b1');
select throws_ok($$ select pg_temp.revise('01',0,true) $$,'42501',null,'a text is not a live share');
select is((pg_temp.revise('01',0)).payload->>'version','1','edit replaces the envelope in place');
select is((select sealed_envelope from public.chat_message_edits), 'signed.first.version','the original is stored encrypted');
select throws_ok($$ select pg_temp.revise('01',0) $$,'P7503',null,'a stale editor cannot overwrite the latest version');
select is((pg_temp.post('01')).payload->>'sealed','signed.next.version','a retry cannot undo an edit');
select throws_ok($$ select public.revise_sealed_message((select id from public.chat_messages where client_id=pg_temp.ident('01')),
      1,'signed.next.version','{}') $$,'P7502',null,'directory is checked for edits');
select throws_ok($$ select pg_temp.post('02',5) $$,'22023',null,'reject unknown live duration');
select ok((pg_temp.post('02',15)).location is null,'live coordinates are not stored in location');
select is((select live_until from public.chat_messages where client_id=pg_temp.ident('02')),
  null::timestamptz,'old clients never resume an encrypted share as plaintext');
select ok((pg_temp.revise('02',0,true)).sealed_live_until>now(),'live encrypted refresh retains the deadline');
select is((select count(*) from public.chat_message_edits),1::bigint,'no live coordinate history');
select throws_ok($$ select pg_temp.revise('02',1) $$,'42501',null,'cannot turn a live share into text');
select pg_temp.post('03',60);
select throws_ok($$ select pg_temp.revise('02',1,true) $$,'42501',null,'starting another share ends the first');
select public.stop_live_location((select id from public.chat_messages where client_id=pg_temp.ident('03')));
select throws_ok($$ select pg_temp.revise('03',0,true) $$,'42501',null,'cannot restart a stopped share');
select public.delete_message((select id from public.chat_messages where client_id=pg_temp.ident('01')));
select is((select count(*) from public.chat_message_edits),0::bigint,'removal clears edit history');
select throws_ok($$ select pg_temp.revise('01',1) $$,'42501',null,'deleted messages stay deleted');
select pg_temp.login('a1');
select public.set_channel_sealed_only(pg_temp.ch('general'),false);
select pg_temp.login('b1');
select pg_temp.post('04',15);
select public.send_location(pg_temp.ch('general'),54.0,25.0,5,15,pg_temp.ident('05'));
select throws_ok($$ select pg_temp.revise('04',0,true) $$,'42501',null,'an older client starting a share ends the encrypted one');
select pg_temp.post('06',60);
select ok((select live_until<=clock_timestamp() from public.chat_messages where client_id=pg_temp.ident('05')),
  'starting an encrypted share stops a legacy one');
select public.send_location(pg_temp.ch('general'),54.0,25.0,5,15,pg_temp.ident('05'));
select ok((pg_temp.revise('06',0,true)).sealed_live_until>clock_timestamp(),'a legacy retry does not stop the newer encrypted share');
select * from finish();
rollback;
