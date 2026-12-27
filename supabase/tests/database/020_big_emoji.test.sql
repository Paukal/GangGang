-- pgTAP: big emoji (hold the quick-emoji button): size 1–3, emoji only, members only,
-- editing clears the size.
begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(11);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000020a1', 'a@big.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000020e1', 'e@big.test', '{"given_name":"Eve"}');
insert into public.clubs (id, name) values
  ('00000000-0000-4000-8000-0000000020f1', 'Big Club'),
  ('00000000-0000-4000-8000-0000000020f9', 'Other Club');
insert into public.club_settings (club_id) values
  ('00000000-0000-4000-8000-0000000020f1'), ('00000000-0000-4000-8000-0000000020f9');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000020f1', '00000000-0000-4000-8000-0000000020a1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000020f9', '00000000-0000-4000-8000-0000000020e1', 'member', 'active');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.general() returns uuid language sql security definer as $$
  select id from public.chat_channels where club_id = '00000000-0000-4000-8000-0000000020f1' and slug = 'general'
$$;
grant execute on function pg_temp.general() to authenticated;

select pg_temp.login('00000000-0000-4000-8000-0000000020a1');
select is((public.send_big_emoji(pg_temp.general(), '👍', 3::smallint, '00000000-0000-4000-8000-0000000020c1')).emoji_size,
  3::smallint, 'members send a big emoji');
select is((public.send_big_emoji(pg_temp.general(), '👍', 3::smallint, '00000000-0000-4000-8000-0000000020c1')).id,
  (select id from public.chat_messages where client_id = '00000000-0000-4000-8000-0000000020c1'), 'retrying sends it once');
select is((select emoji_size from public.chat_messages where body = 'plain'), null::smallint, 'normal messages have no size')
  from (select public.send_message(pg_temp.general(), 'plain')) s;
select throws_ok($$ select public.send_big_emoji(pg_temp.general(), 'hello', 2::smallint) $$, 'P0001', null, 'emoji only');
select throws_ok($$ select public.send_big_emoji(pg_temp.general(), '🔥', 4::smallint) $$, 'P0001', null, 'size 1 to 3');
-- Club emoji can be sent big too (only the club's own).
reset role;
insert into public.club_emoji (club_id, name, path, created_by)
values ('00000000-0000-4000-8000-0000000020f1', 'party', '00000000-0000-4000-8000-0000000020f1/p.gif', '00000000-0000-4000-8000-0000000020a1');
select pg_temp.login('00000000-0000-4000-8000-0000000020a1');
select is((public.send_big_emoji(pg_temp.general(), ':party:', 2::smallint)).emoji_size, 2::smallint, 'a club emoji can be sent big');
select throws_ok($$ select public.send_big_emoji(pg_temp.general(), ':nope:', 2::smallint) $$, 'P0001', 'Not an emoji', 'unknown club emoji are refused');
select throws_ok($$ update public.chat_messages set emoji_size = 3 $$, '42501', null, 'the size can''t be written directly');
select lives_ok($$ select public.edit_message((select id from public.chat_messages where client_id = '00000000-0000-4000-8000-0000000020c1'), 'never mind') $$,
  'the sender edits it');
select is((select emoji_size from public.chat_messages where client_id = '00000000-0000-4000-8000-0000000020c1'), null::smallint,
  'editing makes it a normal message');

select pg_temp.login('00000000-0000-4000-8000-0000000020e1');
select throws_ok($$ select public.send_big_emoji(pg_temp.general(), '🔥', 2::smallint) $$, '42501', null, 'other clubs can''t post');

select * from finish();
rollback;
