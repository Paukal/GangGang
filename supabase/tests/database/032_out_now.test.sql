-- pgTAP: "I'm out" / "I'm free" statuses.
begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(20);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000032a1', 'a@out.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000032b1', 'b@out.test', '{"given_name":"Bob"}'),
  ('00000000-0000-4000-8000-0000000032c1', 'c@out.test', '{"given_name":"Cid"}'),
  ('00000000-0000-4000-8000-0000000032e1', 'e@out.test', '{"given_name":"Eve"}');
insert into public.clubs (id, name) values
  ('00000000-0000-4000-8000-0000000032f1', 'Out Club'),
  ('00000000-0000-4000-8000-0000000032f9', 'Other Club');
insert into public.club_settings (club_id) values
  ('00000000-0000-4000-8000-0000000032f1'), ('00000000-0000-4000-8000-0000000032f9');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000032f1', '00000000-0000-4000-8000-0000000032a1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000032f1', '00000000-0000-4000-8000-0000000032b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000032f1', '00000000-0000-4000-8000-0000000032c1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000032f9', '00000000-0000-4000-8000-0000000032e1', 'admin', 'active');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.status(p_note text) returns uuid language sql security definer as $$
  select id from public.out_statuses where note = p_note
$$;
grant execute on function pg_temp.status(text) to authenticated;

-- Bob and Cid have push on.
select pg_temp.login('00000000-0000-4000-8000-0000000032b1');
select public.save_push_subscription('https://push.example/b32', 'BPkey', 'authkey', 'Test UA');
select pg_temp.login('00000000-0000-4000-8000-0000000032c1');
select public.save_push_subscription('https://push.example/c32', 'BPkey', 'authkey', 'Test UA');

select pg_temp.login('00000000-0000-4000-8000-0000000032a1');
select lives_ok($$ select public.start_out('00000000-0000-4000-8000-0000000032f1', 'out', ' Bar X ', 120) $$,
  'post "I''m out"');
reset role;
select is((select note from public.out_statuses where user_id = '00000000-0000-4000-8000-0000000032a1'), 'Bar X',
  'the note is trimmed');
select ok((select until between now() + interval '119 minutes' and now() + interval '121 minutes'
             from public.out_statuses where note = 'Bar X'), 'lasts the chosen time');
select is((select count(*)::int from public.notifications where category = 'spontaneous' and title = '🍻 Ann is out: Bar X'), 2,
  'everyone else in the club is told');
select is((select count(*)::int from public.notifications
            where category = 'spontaneous' and user_id = '00000000-0000-4000-8000-0000000032a1'), 0, 'not the poster');
select alike((select body from public.chat_messages where sender_id = '00000000-0000-4000-8000-0000000032a1'),
  '🍻 I''m out: Bar X · until %. Join me!', 'posted in the Meet chat');
select is((select c.slug from public.chat_messages m join public.chat_channels c on c.id = m.channel_id
            where m.sender_id = '00000000-0000-4000-8000-0000000032a1'), 'weekly', 'in Meet');
select is((select count(*)::int from public.notification_deliveries d
            join public.chat_messages m on m.id = d.chat_message_id
           where m.sender_id = '00000000-0000-4000-8000-0000000032a1'), 0,
  'no second, ordinary chat push for that post');
select is((select chat_message_id is not null from public.out_statuses where note = 'Bar X'), true,
  'the status knows its chat post');

-- Answers.
select pg_temp.login('00000000-0000-4000-8000-0000000032b1');
select lives_ok($$ select public.respond_out(pg_temp.status('Bar X'), 'coming') $$, 'answer "I''m coming"');
select public.respond_out(pg_temp.status('Bar X'), 'coming');
reset role;
select is((select count(*)::int from public.notifications where title = '🙌 Bob is coming'), 1,
  'the poster is told once');
select pg_temp.login('00000000-0000-4000-8000-0000000032a1');
select throws_ok($$ select public.respond_out(pg_temp.status('Bar X'), 'coming') $$, 'P0001', null,
  'not to your own status');
select pg_temp.login('00000000-0000-4000-8000-0000000032e1');
select throws_ok($$ select public.respond_out(pg_temp.status('Bar X'), 'coming') $$, '42501', null,
  'other clubs can''t answer');
select is((select count(*)::int from public.out_statuses), 0, 'other clubs can''t see it');

-- A new status replaces the old one; a quick second one isn't pushed again.
select pg_temp.login('00000000-0000-4000-8000-0000000032a1');
select public.start_out('00000000-0000-4000-8000-0000000032f1', 'free', 'pizza?', 0);
reset role;
select is((select count(*)::int from public.out_statuses
            where user_id = '00000000-0000-4000-8000-0000000032a1' and ended_at is null), 1,
  'one active status each');
select is((select count(*)::int from public.notifications where title like '🙋 Ann is free%'), 0,
  'at most one push every 2 hours');
select ok((select (until at time zone 'Europe/Vilnius')::time = time '04:00' from public.out_statuses where note = 'pizza?'),
  'tonight lasts until 04:00');

-- Ending.
select pg_temp.login('00000000-0000-4000-8000-0000000032b1');
select throws_ok($$ select public.end_out(pg_temp.status('pizza?')) $$, '42501', null, 'only the poster ends it');
select pg_temp.login('00000000-0000-4000-8000-0000000032a1');
select public.end_out(pg_temp.status('pizza?'));
select pg_temp.login('00000000-0000-4000-8000-0000000032b1');
select throws_ok($$ select public.respond_out(pg_temp.status('pizza?'), 'coming') $$, 'P0001', null,
  'no answers once it has ended');
select throws_ok($$ select public.start_out('00000000-0000-4000-8000-0000000032f1', 'out', 'x', 30) $$, 'P0001', null,
  'only 1 h, 2 h, 4 h or tonight');

select * from finish();
rollback;
