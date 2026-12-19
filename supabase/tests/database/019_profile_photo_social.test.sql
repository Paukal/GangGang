-- pgTAP: emoji reactions and comments on profile photos.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(16);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000019a1', 'a@photo.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000019b1', 'b@photo.test', '{"given_name":"Bob"}'),
  ('00000000-0000-4000-8000-0000000019c1', 'c@photo.test', '{"given_name":"Cid"}'),
  ('00000000-0000-4000-8000-0000000019e1', 'e@photo.test', '{"given_name":"Eve"}');
insert into public.clubs (id, name) values
  ('00000000-0000-4000-8000-0000000019f1', 'Photo Club'),
  ('00000000-0000-4000-8000-0000000019f9', 'Other Club');
insert into public.club_settings (club_id) values
  ('00000000-0000-4000-8000-0000000019f1'), ('00000000-0000-4000-8000-0000000019f9');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000019f1', '00000000-0000-4000-8000-0000000019a1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000019f1', '00000000-0000-4000-8000-0000000019b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000019f1', '00000000-0000-4000-8000-0000000019c1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000019f9', '00000000-0000-4000-8000-0000000019e1', 'admin', 'active');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
-- Ann has an uploaded photo, Bob only a Google picture, Cid no photo.
reset role;
update public.profiles set avatar_path = '00000000-0000-4000-8000-0000000019a1/one.webp' where id = '00000000-0000-4000-8000-0000000019a1';
update public.profiles set avatar_path = null, avatar_url = 'https://lh3.googleusercontent.com/bob=s96-c' where id = '00000000-0000-4000-8000-0000000019b1';
update public.profiles set avatar_path = null, avatar_url = null where id = '00000000-0000-4000-8000-0000000019c1';

select pg_temp.login('00000000-0000-4000-8000-0000000019b1');
select public.set_photo_reaction('00000000-0000-4000-8000-0000000019a1', '👍');
select is((select count(*)::int from public.profile_photo_reactions), 1, 'members react to a photo');
select public.set_photo_reaction('00000000-0000-4000-8000-0000000019a1', '😂');
select is((select emoji from public.profile_photo_reactions), '😂', 'one reaction each: a new emoji replaces it');
select throws_ok($$ select public.set_photo_reaction('00000000-0000-4000-8000-0000000019a1', 'lol') $$, 'P0001', null, 'only emoji');
select throws_ok($$ select public.set_photo_reaction('00000000-0000-4000-8000-0000000019b1', '👍') $$, 'P0001', null, 'not your own');
select throws_ok($$ select public.set_photo_reaction('00000000-0000-4000-8000-0000000019c1', '👍') $$, '42501', null, 'no photo, nothing to react to');
select lives_ok($$ select public.add_photo_comment('00000000-0000-4000-8000-0000000019a1', '  Nice one!  ') $$, 'members comment');
select is((select body from public.profile_photo_comments limit 1), 'Nice one!', 'comments are trimmed');
select throws_ok($$ select public.add_photo_comment('00000000-0000-4000-8000-0000000019a1', '   ') $$, 'P0001', null, 'not empty');

reset role;
select is((select count(*)::int from public.notifications where category = 'photo'
            and user_id = '00000000-0000-4000-8000-0000000019a1'), 2, 'the owner hears about the reaction (once) and the comment');

select pg_temp.login('00000000-0000-4000-8000-0000000019c1');
select is((select count(*)::int from public.profile_photo_reactions), 1, 'club members see reactions');
select throws_ok($$ select public.delete_photo_comment((select id from public.profile_photo_comments limit 1)) $$,
  '42501', null, 'others can''t delete a comment');
select pg_temp.login('00000000-0000-4000-8000-0000000019a1');
select lives_ok($$ select public.delete_photo_comment((select id from public.profile_photo_comments limit 1)) $$,
  'the photo''s owner can');

select pg_temp.login('00000000-0000-4000-8000-0000000019e1');
select is((select count(*)::int from public.profile_photo_reactions), 0, 'other clubs see nothing');
select throws_ok($$ select public.set_photo_reaction('00000000-0000-4000-8000-0000000019a1', '👍') $$, '42501', null, 'or react');

-- A new photo starts fresh.
reset role;
update public.profiles set avatar_path = '00000000-0000-4000-8000-0000000019a1/two.webp' where id = '00000000-0000-4000-8000-0000000019a1';
select pg_temp.login('00000000-0000-4000-8000-0000000019b1');
select is((select count(*)::int from public.profile_photo_reactions
            where photo_key = '00000000-0000-4000-8000-0000000019a1/two.webp'), 0, 'a new photo has no reactions yet');
select public.set_photo_reaction('00000000-0000-4000-8000-0000000019a1', '❤️');
select public.set_photo_reaction('00000000-0000-4000-8000-0000000019a1', null);
select is((select count(*)::int from public.profile_photo_reactions
            where photo_key = '00000000-0000-4000-8000-0000000019a1/two.webp'), 0, 'null removes your reaction');

select * from finish();
rollback;
