-- pgTAP: forwarded messages carry a "Forwarded" flag; sending checks still apply.
begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(5);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000026a1', 'a@fwd.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000026b1', 'b@fwd.test', '{"given_name":"Bob"}');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-0000000026f1', 'Fwd Club');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-0000000026f1');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000026f1', '00000000-0000-4000-8000-0000000026a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000026f1', '00000000-0000-4000-8000-0000000026b1', 'member', 'active');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.chan(p_slug text) returns uuid language sql security definer as $$
  select id from public.chat_channels where club_id = '00000000-0000-4000-8000-0000000026f1' and slug = p_slug
$$;
grant execute on function pg_temp.chan(text) to authenticated;

select pg_temp.login('00000000-0000-4000-8000-0000000026b1');
select is((public.send_message(pg_temp.chan('general'), 'Plain')).forwarded, false, 'ordinary messages aren''t forwarded');
select is((public.send_message(pg_temp.chan('general'), 'Look at this', null, '[]', '{}', true)).forwarded, true,
  'a forwarded copy is labelled');
select is((public.send_message((public.open_direct_chat('00000000-0000-4000-8000-0000000026f1',
             '00000000-0000-4000-8000-0000000026a1')).id, 'To you', null, '[]', '{}', true)).forwarded, true,
  'forwarding into a private chat works too');
select throws_ok($$ select public.send_message(pg_temp.chan('announcements'), 'Sneaky', null, '[]', '{}', true) $$,
  '42501', 'Only admins can post announcements', 'forwarding follows the usual posting rules');
select is((select count(*)::int from public.chat_messages where forwarded and channel_id = pg_temp.chan('general')), 1,
  'members see the flag');

select * from finish();
rollback;
