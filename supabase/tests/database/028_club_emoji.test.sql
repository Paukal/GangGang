-- pgTAP: club emoji. Members add (name rules, own uploaded file, max 50), creator/admin delete,
-- reactions accept :name: from your club only, other clubs see nothing.
begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(14);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000028a1', 'a@emo.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000028b1', 'b@emo.test', '{"given_name":"Bob"}'),
  ('00000000-0000-4000-8000-0000000028c1', 'c@emo.test', '{"given_name":"Cat"}'),
  ('00000000-0000-4000-8000-0000000028e1', 'e@emo.test', '{"given_name":"Eve"}');
insert into public.clubs (id, name) values
  ('00000000-0000-4000-8000-0000000028f1', 'Emo Club'), ('00000000-0000-4000-8000-0000000028f9', 'Other');
insert into public.club_settings (club_id) values
  ('00000000-0000-4000-8000-0000000028f1'), ('00000000-0000-4000-8000-0000000028f9');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000028f1', '00000000-0000-4000-8000-0000000028a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000028f1', '00000000-0000-4000-8000-0000000028b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000028f1', '00000000-0000-4000-8000-0000000028c1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000028f9', '00000000-0000-4000-8000-0000000028e1', 'admin', 'active');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.upload(p_name text, p_owner uuid) returns void language sql security definer as $$
  insert into storage.objects (bucket_id, name, owner_id) values ('club-emoji', p_name, p_owner::text)
$$;
grant execute on function pg_temp.upload(text, uuid) to authenticated;
create function pg_temp.general() returns uuid language sql security definer as $$
  select id from public.chat_channels where club_id = '00000000-0000-4000-8000-0000000028f1' and slug = 'general'
$$;
grant execute on function pg_temp.general() to authenticated;

select pg_temp.login('00000000-0000-4000-8000-0000000028b1');
select pg_temp.upload('00000000-0000-4000-8000-0000000028f1/party.gif', '00000000-0000-4000-8000-0000000028b1');
select is((public.add_club_emoji('00000000-0000-4000-8000-0000000028f1', ' Party ', '00000000-0000-4000-8000-0000000028f1/party.gif')).name,
  'party', 'a member adds an emoji (name lowercased)');
select is((select animated from public.club_emoji where name = 'party'), true, 'GIFs are marked animated');
select throws_ok($$ select public.add_club_emoji('00000000-0000-4000-8000-0000000028f1', 'party', '00000000-0000-4000-8000-0000000028f1/party.gif') $$,
  'P0001', 'There''s already a :party: emoji', 'names are unique in the club');
select throws_ok($$ select public.add_club_emoji('00000000-0000-4000-8000-0000000028f1', 'no spaces!', '00000000-0000-4000-8000-0000000028f1/party.gif') $$,
  'P0001', 'Use 2–32 letters, numbers or _ for the name', 'name rules');
select throws_ok($$ select public.add_club_emoji('00000000-0000-4000-8000-0000000028f1', 'ghost', '00000000-0000-4000-8000-0000000028f1/missing.webp') $$,
  'P0001', 'Image not found', 'the image must be uploaded first');

-- The 50 limit.
reset role;
insert into public.club_emoji (club_id, name, path, created_by)
select '00000000-0000-4000-8000-0000000028f1', 'e' || g, '00000000-0000-4000-8000-0000000028f1/e' || g || '.webp',
       '00000000-0000-4000-8000-0000000028c1'
  from generate_series(1, 49) g;
select pg_temp.login('00000000-0000-4000-8000-0000000028b1');
select pg_temp.upload('00000000-0000-4000-8000-0000000028f1/one_more.webp', '00000000-0000-4000-8000-0000000028b1');
select throws_ok($$ select public.add_club_emoji('00000000-0000-4000-8000-0000000028f1', 'one_more', '00000000-0000-4000-8000-0000000028f1/one_more.webp') $$,
  'P0001', 'The club already has 50 emoji. Remove one first.', 'at most 50 per club');

-- Reactions.
select lives_ok($$ select public.set_reaction((public.send_message(pg_temp.general(), 'Hi')).id, ':party:') $$,
  'a club emoji works as a reaction');
select throws_ok($$ select public.set_reaction((select id from public.chat_messages limit 1), ':nope:') $$,
  'P0001', 'Not an emoji', 'unknown club emoji are refused');
select throws_ok($$ select public.set_reaction((select id from public.chat_messages limit 1), 'hello') $$,
  'P0001', 'Not an emoji', 'plain text is still refused');

-- Deleting.
select throws_ok($$ select public.delete_club_emoji((select id from public.club_emoji where name = 'e1')) $$,
  '42501', 'Emoji not found', 'others can''t remove your emoji');
select lives_ok($$ select public.delete_club_emoji((select id from public.club_emoji where name = 'party')) $$,
  'the creator removes their emoji');
reset role;
select is((select count(*)::int from public.storage_cleanup where bucket = 'club-emoji'
             and name = '00000000-0000-4000-8000-0000000028f1/party.gif'), 1, 'its file is queued for removal');
select pg_temp.login('00000000-0000-4000-8000-0000000028a1');
select lives_ok($$ select public.delete_club_emoji((select id from public.club_emoji where name = 'e1')) $$,
  'admins remove any emoji');

select pg_temp.login('00000000-0000-4000-8000-0000000028e1');
select is((select count(*)::int from public.club_emoji), 0, 'other clubs see nothing');

select * from finish();
rollback;
