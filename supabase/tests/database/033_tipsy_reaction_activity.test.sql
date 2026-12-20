-- pgTAP: the drunk-o-meter on statuses, and photo reactions in "Latest activity".
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(20);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000033a1', 'a@tipsy.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000033b1', 'b@tipsy.test', '{"given_name":"Bob"}');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-0000000033f1', 'Tipsy Club');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-0000000033f1');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000033f1', '00000000-0000-4000-8000-0000000033a1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000033f1', '00000000-0000-4000-8000-0000000033b1', 'member', 'active');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;

-- Drunk-o-meter. The club has one club emoji, so the surprise is that one.
reset role;
insert into public.club_emoji (club_id, name, path, created_by) values
  ('00000000-0000-4000-8000-0000000033f1', 'party', '00000000-0000-4000-8000-0000000033f1/party.webp',
   '00000000-0000-4000-8000-0000000033a1');
select pg_temp.login('00000000-0000-4000-8000-0000000033a1');
select throws_ok($$ select public.start_out('00000000-0000-4000-8000-0000000033f1', 'out', 'Bar', 60, null, 120::smallint) $$,
  'P0001', null, 'the meter goes from 0 to 100');
select lives_ok($$ select public.start_out('00000000-0000-4000-8000-0000000033f1', 'out', 'Bar', 60, null, 40::smallint) $$,
  'post with a drunk-o-meter');
reset role;
select is((select tipsy::int from public.out_statuses), 40, 'it is saved');
select is((select tipsy_emoji from public.out_statuses), ':party:', 'a random club emoji is picked when posting');
select pg_temp.login('00000000-0000-4000-8000-0000000033a1');
select public.set_out_tipsy((select id from public.out_statuses), 75::smallint);
select is((select tipsy::int from public.out_statuses), 75, 'the poster changes it later');
select is((select tipsy_emoji from public.out_statuses), ':party:', 'the emoji stays when the level changes');
select is((select count(*)::int from public.notifications where category = 'spontaneous'), 0,
  'changing it notifies nobody new');
select pg_temp.login('00000000-0000-4000-8000-0000000033b1');
select is((select tipsy::int from public.out_statuses), 75, 'everyone in the club sees it');
select throws_ok($$ select public.set_out_tipsy((select id from public.out_statuses), 10::smallint) $$,
  '42501', null, 'only the poster changes it');

-- Photo reactions in the feed.
reset role;
update public.profiles set avatar_path = '00000000-0000-4000-8000-0000000033a1/one.webp'
 where id = '00000000-0000-4000-8000-0000000033a1';
delete from public.club_activity;
select pg_temp.login('00000000-0000-4000-8000-0000000033b1');
select public.set_photo_reaction('00000000-0000-4000-8000-0000000033a1', '👍');
select is((select kind || ' ' || emoji from public.club_activity), 'photo_reaction 👍',
  'a reaction shows in the feed');
select public.set_photo_reaction('00000000-0000-4000-8000-0000000033a1', '😂');
select is((select count(*)::int from public.club_activity), 1, 'changing it keeps one line');
select is((select emoji from public.club_activity), '😂', 'with the new emoji');
select public.set_photo_reaction('00000000-0000-4000-8000-0000000033a1', null);
select is((select count(*)::int from public.club_activity), 0, 'taking it back removes the line');
select throws_ok($$ insert into public.club_activity (club_id, actor_id, kind, emoji)
  values ('00000000-0000-4000-8000-0000000033f1', '00000000-0000-4000-8000-0000000033b1', 'photo_reaction', 'x') $$,
  '42501', null, 'members can''t write the feed');

-- Channel photos: any member, from their own uploaded file; outsiders can't.
reset role;
insert into public.chat_channels (id, club_id, slug, name, kind, created_by) values
  ('00000000-0000-4000-8000-0000000033c1', '00000000-0000-4000-8000-0000000033f1', 'ann-ch', 'Ann''s', 'public',
   '00000000-0000-4000-8000-0000000033a1');
insert into storage.objects (bucket_id, name, owner) values
  ('avatars', '00000000-0000-4000-8000-0000000033a1/channel-1.webp', '00000000-0000-4000-8000-0000000033a1'),
  ('avatars', '00000000-0000-4000-8000-0000000033b1/channel-2.webp', '00000000-0000-4000-8000-0000000033b1');
select pg_temp.login('00000000-0000-4000-8000-0000000033a1');
select lives_ok($$ select public.set_channel_photo('00000000-0000-4000-8000-0000000033c1',
  '00000000-0000-4000-8000-0000000033a1/channel-1.webp') $$, 'the creator sets a photo');
select is((select photo_path from public.chat_channels where id = '00000000-0000-4000-8000-0000000033c1'),
  '00000000-0000-4000-8000-0000000033a1/channel-1.webp', 'members see it');
select throws_ok($$ select public.set_channel_photo('00000000-0000-4000-8000-0000000033c1',
  '00000000-0000-4000-8000-0000000033b1/channel-2.webp') $$, 'P0001', null, 'only from your own uploads');
select pg_temp.login('00000000-0000-4000-8000-0000000033b1');
select lives_ok($$ select public.set_channel_photo('00000000-0000-4000-8000-0000000033c1',
  '00000000-0000-4000-8000-0000000033b1/channel-2.webp') $$, 'any member can change it');
select pg_temp.login('00000000-0000-4000-8000-0000000033a1');
select public.set_channel_photo('00000000-0000-4000-8000-0000000033c1', null);
select is((select photo_path from public.chat_channels where id = '00000000-0000-4000-8000-0000000033c1'), null,
  'null removes it');

reset role;
insert into auth.users (id, email) values ('00000000-0000-4000-8000-0000000033e1', 'e@tipsy.test');
select pg_temp.login('00000000-0000-4000-8000-0000000033e1');
select throws_ok($$ select public.set_channel_photo('00000000-0000-4000-8000-0000000033c1', null) $$,
  '42501', null, 'people outside the club can''t');

select * from finish();
rollback;
