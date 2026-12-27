-- pgTAP: voice plays, edit history, scheduled messages.
begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(12);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000043a1', 'ann@cx.test'),
  ('00000000-0000-4000-8000-0000000043b1', 'bob@cx.test'),
  ('00000000-0000-4000-8000-0000000043c1', 'out@cx.test');
update public.profiles set first_name = 'Ann' where id = '00000000-0000-4000-8000-0000000043a1';
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-0000000043f1', 'CX');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-0000000043f1');
insert into public.club_members (club_id, user_id, role, status, created_at) values
  ('00000000-0000-4000-8000-0000000043f1', '00000000-0000-4000-8000-0000000043a1', 'admin', 'active', now() - interval '1 day'),
  ('00000000-0000-4000-8000-0000000043f1', '00000000-0000-4000-8000-0000000043b1', 'member', 'active', now() - interval '1 day');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create temp table g as select id from public.chat_channels
 where club_id = '00000000-0000-4000-8000-0000000043f1' and slug = 'general';
grant select on g to authenticated;
create temp table m (id uuid);
grant select, insert on m to authenticated;

-- Voice plays.
select pg_temp.login('00000000-0000-4000-8000-0000000043a1');
insert into m select (public.send_message((select id from g), 'first')).id;
select public.mark_voice_played((select id from m));
select pg_temp.login('00000000-0000-4000-8000-0000000043b1');
select public.mark_voice_played((select id from m));
select public.mark_voice_played((select id from m));
select is((select array_agg(user_id) from public.chat_voice_plays),
  array['00000000-0000-4000-8000-0000000043b1']::uuid[], 'a play is counted once, and not for the sender');
select pg_temp.login('00000000-0000-4000-8000-0000000043c1');
select throws_ok($$ select public.mark_voice_played((select id from m)) $$, '42501', null, 'outsiders can''t');
select is((select count(*)::int from public.chat_voice_plays), 0, 'outsiders don''t see plays');

-- Edit history.
select pg_temp.login('00000000-0000-4000-8000-0000000043a1');
select public.edit_message((select id from m), 'second');
select public.edit_message((select id from m), 'third');
select pg_temp.login('00000000-0000-4000-8000-0000000043b1');
select is((select array_agg(body order by edited_at, body) from public.chat_message_edits),
  array['first', 'second'], 'members see the earlier versions');
select pg_temp.login('00000000-0000-4000-8000-0000000043c1');
select is((select count(*)::int from public.chat_message_edits), 0, 'outsiders don''t');
select pg_temp.login('00000000-0000-4000-8000-0000000043a1');
select public.delete_message((select id from m));
reset role;
select is((select count(*)::int from public.chat_message_edits), 0, 'deleting a message forgets its history');

-- Scheduled messages.
select pg_temp.login('00000000-0000-4000-8000-0000000043a1');
select throws_ok($$ select public.schedule_message((select id from g), 'too soon', now()) $$, 'P0001', null,
  'at least a minute ahead');
select lives_ok($$ select public.schedule_message((select id from g), 'Pizza at 18:00?', now() + interval '2 hours') $$,
  'members schedule a message');
select lives_ok($$ select public.schedule_message((select id from g), 'never mind', now() + interval '3 hours') $$,
  'and another');
select public.cancel_scheduled_message((select id from public.chat_scheduled_messages where body = 'never mind'));
select pg_temp.login('00000000-0000-4000-8000-0000000043b1');
select is((select count(*)::int from public.chat_scheduled_messages), 0, 'others don''t see my scheduled messages');
reset role;
select is(public.send_scheduled_messages(now() + interval '5 hours'), 1, 'due messages are sent (not cancelled ones)');
select is((select sender_id from public.chat_messages where body = 'Pizza at 18:00?'),
  '00000000-0000-4000-8000-0000000043a1'::uuid, 'sent as its author');

select * from finish();
rollback;
