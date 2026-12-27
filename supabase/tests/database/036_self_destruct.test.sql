-- pgTAP: self-destructing messages.
begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(9);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000036a1', 'a@sd.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000036b1', 'b@sd.test', '{"given_name":"Bob"}');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-0000000036f1', 'SD Club');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-0000000036f1');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000036f1', '00000000-0000-4000-8000-0000000036a1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000036f1', '00000000-0000-4000-8000-0000000036b1', 'member', 'active');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.general() returns uuid language sql security definer as $$
  select id from public.chat_channels
   where club_id = '00000000-0000-4000-8000-0000000036f1' and slug = 'general'
$$;
grant execute on function pg_temp.general() to authenticated;

-- Bob has push on.
select pg_temp.login('00000000-0000-4000-8000-0000000036b1');
select public.save_push_subscription('https://push.example/b36', 'BPkey', 'authkey', 'Test UA');

select pg_temp.login('00000000-0000-4000-8000-0000000036a1');
select throws_ok($$ select public.send_message(pg_temp.general(), 'x', null, '[]', '{}', false, null, 30) $$,
  'P0001', null, 'only the offered timers');
select lives_ok($$ select public.send_message(pg_temp.general(), 'secret plan', null, '[]', '{}', false, null, 60) $$,
  'send with a 1 minute timer');
select ok((select expires_at between now() + interval '59 seconds' and now() + interval '61 seconds'
             from public.chat_messages where body = 'secret plan'), 'expires in a minute');
select public.send_message(pg_temp.general(), 'normal one');
select is((select expires_at from public.chat_messages where body = 'normal one'), null,
  'ordinary messages stay');
select throws_ok($$ select public.set_message_pin((select id from public.chat_messages where body = 'secret plan'), true) $$,
  'P0001', null, 'can''t be pinned');

reset role;
select is((select d.body from public.notification_deliveries d
             join public.chat_messages m on m.id = d.chat_message_id
            where m.body = 'secret plan' and d.user_id = '00000000-0000-4000-8000-0000000036b1'),
  '⏱ Self-destructing message', 'the push doesn''t show the text');
select is(public.expire_timed_messages(now() + interval '30 seconds'), 0, 'not yet');
select is(public.expire_timed_messages(now() + interval '2 minutes'), 1, 'deleted when the time is up');
select ok(exists (select 1 from public.chat_messages where body = 'normal one')
          and not exists (select 1 from public.chat_messages where body = 'secret plan'),
  'only the timed one is gone');

select * from finish();
rollback;
