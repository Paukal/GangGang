-- 8.7 game metadata and titles with production encrypted chat defaults.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select plan(52);

create function pg_temp.ident(suffix text) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-0000000066' || suffix)::uuid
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
create function pg_temp.game(answer int default 1) returns jsonb language sql as $$
  select jsonb_build_object('question','Red or black?', 'option_a','Red', 'option_b','Black', 'correct',answer)
$$;
create function pg_temp.message(client text) returns uuid language sql as $$
  select id from public.chat_messages where client_id=pg_temp.ident(client)
$$;
create function pg_temp.photo(client text, game jsonb default null, photo boolean default true,
                               hidden boolean default false, timer integer default null)
returns public.chat_messages language sql as $$
  select public.send_sealed_message(pg_temp.general(), pg_temp.ident(client),
    'header.' || translate(encode(convert_to(jsonb_build_object('boxes', jsonb_build_object('recipients',
      (select jsonb_agg(jsonb_build_object('header',jsonb_build_object('user',pg_temp.ident(x))))
       from unnest(array['a1','b1','e1','f1']) x)))::text, 'UTF8'), 'base64'), E'+/=\n','-_') || '.signature',
    public.chat_key_roster(pg_temp.general()), clock_timestamp() + interval '1 minute',
    p_paths => array[pg_temp.path(client)], p_view_once => hidden, p_gift => game is not null,
    p_visual => true, p_photo => photo, p_gamble => game, p_expires_in => timer)
$$;

insert into auth.users (id,email) select pg_temp.ident(x), x||'@sealed-games.test' from unnest(array['a1','b1','d1','e1','f1']) x;
insert into public.clubs (id,name) values (pg_temp.ident('c1'),'Encrypted games');
insert into public.club_settings (club_id) values (pg_temp.ident('c1'));
insert into public.club_members (club_id,user_id,role,status) values
  (pg_temp.ident('c1'), pg_temp.ident('a1'),'admin','active'),
  (pg_temp.ident('c1'), pg_temp.ident('b1'),'member','active'),
  (pg_temp.ident('c1'), pg_temp.ident('d1'),'member','active'),
  (pg_temp.ident('c1'), pg_temp.ident('e1'),'admin','active'),
  (pg_temp.ident('c1'), pg_temp.ident('f1'),'member','active');
insert into public.points_ledger (club_id,user_id,kind,delta,points,source,reason)
  select pg_temp.ident('c1'),pg_temp.ident(x),'attended',1,10,'admin','test' from unnest(array['a1','d1','f1']) x;

select pg_temp.login('a1');
select public.set_member_gift_photos(pg_temp.ident('c1'), pg_temp.ident('b1'), true);
select public.set_member_gamble_every(pg_temp.ident('c1'),pg_temp.ident('b1'),2::smallint,'Red or black?','Red','Black');
select pg_temp.login('b1');
select public.chat_key_set(jsonb_build_object(
    'enc', jsonb_build_object('kty','EC','crv','P-256','x',repeat('x',43),'y',repeat('y',43)),
    'sig', jsonb_build_object('kty','EC','crv','P-256','x',repeat('x',43),'y',repeat('z',43))),
  'header..abcdefghijklmnop.ciphertext.abcdefghijklmnopqrstuv',repeat('b',64));
insert into storage.objects (bucket_id,name,owner_id)
  select 'chat-sealed',pg_temp.path(x),pg_temp.ident('b1')::text
    from unnest(array['01','02','03','04','05','06']) x;

select throws_ok($$ select public.send_gamble(pg_temp.general(),'[]','Q','A','B',1::smallint) $$,
  '42501',null,'retired unencrypted game endpoint');
select ok((pg_temp.photo('01')).gift,'first photo follows the member gift rule');
select is((pg_temp.photo('01')).id,pg_temp.message('01'),'an exact retry keeps the original photo');
select ok((pg_temp.photo('02',pg_temp.game(),false)).gift,'a manual video gamble never advances the photo counter');
select is((select question from public.my_gamble_turn(pg_temp.general())), 'Red or black?', 'second photo needs the preset');
select throws_ok($$ select pg_temp.photo('03') $$, 'P7601',null,'cannot omit required choice');
select throws_ok($$ select pg_temp.photo('03',pg_temp.game() || '{"option_b":"Blue"}') $$,
  'P7601',null,'a changed question must be confirmed again');
select throws_ok($$ select pg_temp.photo('03',pg_temp.game(3)) $$, '22023',null,'invalid choice rolls back the insert');
select is(pg_temp.message('03'),null::uuid,'failed attempts leave no orphan message');
select pg_temp.photo('03',pg_temp.game());
select ok((select gift and photos='[]' and payload ? 'sealed' and body='Encrypted message'
             and not (payload ? 'gamble') from public.chat_messages where id=pg_temp.message('03')),
  'wrapping is atomic and ciphertext remains the only media payload');
select is((pg_temp.photo('03',pg_temp.game())).id,pg_temp.message('03'),'retry does not rerun the rule');
select throws_ok($$ select pg_temp.photo('03',pg_temp.game(2)) $$,'42501',null,'retry cannot change answer');
select is(public.gamble_answer(pg_temp.message('03')),1::smallint,'only the setter has the answer before bets');
select throws_ok($$ select public.set_message_gift(pg_temp.message('03'),false) $$,
  'P0001','Gamble surprises stay wrapped','a gamble cannot be unwrapped for the whole room');
select throws_ok($$ select pg_temp.photo('04',pg_temp.game(),true,true) $$,'22023',null,'one-time photos cannot become games');
select throws_ok($$ select pg_temp.photo('04',pg_temp.game(),true,false,60) $$,'22023',null,'timer cannot become a game');
select pg_temp.photo('04',null,false,true);
select pg_temp.photo('05',null,false);
select ok(public.can_access_chat_sealed(pg_temp.path('03'),false),'the sender can read their encrypted gamble');
select pg_temp.login('e1');
select ok(not public.can_access_chat_sealed(pg_temp.path('03'),false),'an admin with no bet cannot fetch the encrypted gamble');
select is((select count(*) from storage.objects where bucket_id='chat-sealed' and name=pg_temp.path('03')),
  0::bigint,'storage hides the file before a free open');
select lives_ok($$ select public.open_gamble_free(pg_temp.message('03')) $$,'a zero-point member can open an encrypted gamble');
select is((select count(*) from storage.objects where bucket_id='chat-sealed' and name=pg_temp.path('03')),
  1::bigint,'storage permits the recorded free open');
reset role;
insert into public.points_ledger (club_id,user_id,kind,delta,points,source,reason)
  values (pg_temp.ident('c1'),pg_temp.ident('e1'),'attended',1,10,'admin','later points');
select pg_temp.login('e1');
select lives_ok($$ select public.open_gamble_free(pg_temp.message('03')) $$,'reopening after gaining points is idempotent');
select throws_ok($$ select public.place_gamble_bet(pg_temp.message('03'),1::smallint,5) $$,
  'P0001','You already opened this one for free','earning points cannot convert a free open to a bet');
select is((select count(*) from public.chat_gamble_opens where message_id=pg_temp.message('03')),
  1::bigint,'a retry preserves exactly one free-open record');
select pg_temp.login('d1');
select throws_ok($$ select public.open_gamble_free(pg_temp.message('03')) $$,
  'P0001','This surprise was not shared with you','membership alone cannot unlock an undelivered game');
select throws_ok($$ select public.place_gamble_bet(pg_temp.message('03'),1::smallint,5) $$,
  'P0001','This surprise was not shared with you','cannot charge someone outside the original delivery');
select pg_temp.login('a1');
select is((select gamble_count from public.gift_photo_members where user_id=pg_temp.ident('b1')),2,
  'only two qualifying still photos were counted');
select is(public.gamble_answer(pg_temp.message('03')),null::smallint,'the admin cannot read a preset answer');
select ok(not public.can_access_chat_sealed(pg_temp.path('03'),false),'points do not unlock an unplayed game');
select throws_ok($$ select public.open_gamble_free(pg_temp.message('03')) $$,
  'P0001','You have points: place a bet to open it','the server checks points for a free open');
select ok((public.place_gamble_bet(pg_temp.message('03'),1::smallint,5)).won,'a recipient can bet');
select ok(public.can_access_chat_sealed(pg_temp.path('03'),false),'a bet unlocks the encrypted file');
select lives_ok($$ select public.set_message_gamble(pg_temp.message('01'),'Question','Red','Black',2::smallint) $$,
  'admin can turn an encrypted photo into a game');
select ok(public.can_access_chat_sealed(pg_temp.path('01'),false),'the question setter can read an encrypted gamble');
select throws_ok($$ select public.place_gamble_bet(pg_temp.message('01'),1::smallint,5) $$,
  'P0001',null,'the admin cannot bet after setting the answer');

-- Another admin opened the same photo before the first admin submitted.
-- A player has already seen the choices, even though no bet exists yet.
select pg_temp.login('f1');
select ok(not public.can_access_chat_sealed(pg_temp.path('01'),false),'conversion locks the previously ordinary file');
select is((select question from public.chat_gambles where message_id=pg_temp.message('01')),
  'Question','the player sees the first question');
select pg_temp.login('e1');
select throws_ok($$ select public.set_message_gamble(pg_temp.message('01'),'Other','Yes','No',1::smallint) $$,
  'P0001','This photo is already a gamble surprise','a stale second conversion is refused before the first bet');
select pg_temp.login('a1');
select ok((select question='Question' and option_a='Red' and option_b='Black' and created_by=auth.uid()
           from public.chat_gambles where message_id=pg_temp.message('01')),
  'the original question, options and creator are preserved');
select is(public.gamble_answer(pg_temp.message('01')),2::smallint,'the correct answer cannot change');
select pg_temp.login('f1');
select ok((public.place_gamble_bet(pg_temp.message('01'),2::smallint,4)).won,
  'the person who saw the first question wins with its correct answer');
reset role;
select is((select value from public.title_candidates(pg_temp.ident('c1'),now()-interval '1 day')
           where title='paparazzi'),5::numeric,'activity counts encrypted photos and videos without their content');
select pg_temp.login('b1');
do $$
begin
  for i in 1..20 loop
    perform public.send_sealed_message(pg_temp.general(),gen_random_uuid(),'header.text.signature',
      public.chat_key_roster(pg_temp.general()),clock_timestamp()+interval '1 minute');
  end loop;
end;
$$;
reset role;
select is((select count(*) from public.title_candidates(pg_temp.ident('c1'),now()-interval '1 day')
           where title='novelist'),0::bigint,'ciphertext placeholders never count as author text');

-- Timers and removal of the parent must also hide earlier game data, even
-- before the server cleanup pass and even when the member already played.
select set_config('test.won',pg_temp.message('03')::text,true);
update public.chat_messages set expires_at=now()-interval '1 second' where id=current_setting('test.won')::uuid;
select pg_temp.login('a1');
select is((select count(*) from public.chat_gambles where message_id=current_setting('test.won')::uuid),
  0::bigint,'an expired encrypted photo hides its question');
select is((select count(*) from public.chat_gamble_bets where message_id=current_setting('test.won')::uuid),
  0::bigint,'the earlier bet is hidden with the photo');
select throws_ok($$ select public.place_gamble_bet(current_setting('test.won')::uuid,1::smallint,5) $$,
  'P0001','This surprise is gone','no new points can be spent on expired encrypted media');
select ok(not public.can_access_chat_sealed(pg_temp.path('03'),false),'expiry closes access after betting');
select pg_temp.login('e1');
select ok(not public.can_access_chat_sealed(pg_temp.path('03'),false),'expiry closes access after opening for free');
select is((select count(*) from public.chat_gamble_opens where message_id=current_setting('test.won')::uuid),
  0::bigint,'the free open is hidden at expiry');
select throws_ok($$ select public.open_gamble_free(current_setting('test.won')::uuid) $$,
  'P0001','This surprise is gone','free retries cannot revive an expired game');
select pg_temp.login('b1');
select is(public.gamble_answer(current_setting('test.won')::uuid),null::smallint,'even the setter loses access at expiry');
select set_config('test.deleted',pg_temp.message('02')::text,true);
select public.delete_message(current_setting('test.deleted')::uuid);
select is((select count(*) from public.chat_gambles where message_id=current_setting('test.deleted')::uuid),
  0::bigint,'a deleted photo also hides its question');

select * from finish();
rollback;
