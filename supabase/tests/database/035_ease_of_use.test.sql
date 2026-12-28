-- pgTAP: ease-of-use pass (repeat last week, Home to-dos and birthdays, search, pins,
-- undo ending a status, stacked chat pushes, new notification buttons).
begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(29);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000035a1', 'a@ease.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000035b1', 'b@ease.test', '{"given_name":"Bob"}'),
  ('00000000-0000-4000-8000-0000000035e1', 'e@ease.test', '{"given_name":"Eve"}');
insert into public.clubs (id, name) values
  ('00000000-0000-4000-8000-0000000035f1', 'Ease Club'),
  ('00000000-0000-4000-8000-0000000035f9', 'Other Club');
insert into public.club_settings (club_id) values
  ('00000000-0000-4000-8000-0000000035f1'), ('00000000-0000-4000-8000-0000000035f9');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000035f1', '00000000-0000-4000-8000-0000000035a1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000035f1', '00000000-0000-4000-8000-0000000035b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000035f9', '00000000-0000-4000-8000-0000000035e1', 'admin', 'active');
-- Bob's birthday is in 3 days.
update public.profiles
   set birthday = ((now() at time zone 'Europe/Vilnius')::date + 3) - interval '30 years'
 where id = '00000000-0000-4000-8000-0000000035b1';

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.week_id(p_offset int) returns uuid language sql security definer as $$
  select id from public.weeks
   where club_id = '00000000-0000-4000-8000-0000000035f1'
     and week_start = public.club_week_start('00000000-0000-4000-8000-0000000035f1', now()) + p_offset
$$;
grant execute on function pg_temp.week_id(int) to authenticated;
create function pg_temp.general() returns uuid language sql security definer as $$
  select id from public.chat_channels
   where club_id = '00000000-0000-4000-8000-0000000035f1' and slug = 'general'
$$;
grant execute on function pg_temp.general() to authenticated;

-- ------------------------------------------------------------------ repeat last week
select pg_temp.login('00000000-0000-4000-8000-0000000035a1');
select public.home_week('00000000-0000-4000-8000-0000000035f1');
select is((public.home_week('00000000-0000-4000-8000-0000000035f1') ->> 'can_repeat')::boolean, false,
  'nothing to repeat yet');
select throws_ok($$ select public.repeat_last_week(pg_temp.week_id(0)) $$, 'P0001', null,
  'repeating without last week''s answers fails');

reset role;
select public.ensure_week('00000000-0000-4000-8000-0000000035f1',
  public.club_week_start('00000000-0000-4000-8000-0000000035f1', now()) - 7);
insert into public.weekly_availability (week_id, user_id, day, state)
select pg_temp.week_id(-7), '00000000-0000-4000-8000-0000000035a1', d,
       case when d in (5, 6) then 'available' else 'unavailable' end::public.availability_state
  from generate_series(1, 7) d;

select pg_temp.login('00000000-0000-4000-8000-0000000035a1');
select is((public.home_week('00000000-0000-4000-8000-0000000035f1') ->> 'can_repeat')::boolean, true,
  'last week can be repeated');
select is(public.repeat_last_week(pg_temp.week_id(0)), 7, 'copies 7 days');
select is((select string_agg(state::text, ',' order by day) from public.weekly_availability
            where week_id = pg_temp.week_id(0) and user_id = '00000000-0000-4000-8000-0000000035a1'),
  'unavailable,unavailable,unavailable,unavailable,available,available,unavailable',
  'same answers as last week');
select is((public.home_week('00000000-0000-4000-8000-0000000035f1') ->> 'submitted')::boolean, true,
  'counts as answered');

select pg_temp.login('00000000-0000-4000-8000-0000000035e1');
select throws_ok($$ select public.repeat_last_week(pg_temp.week_id(0)) $$, 'P0002', null,
  'other clubs can''t touch the week');

-- ------------------------------------------------------------------ Home: to-dos, birthdays
reset role;
insert into public.events (id, request_id, club_id, week_start, category, title, starts_at, ends_at, organizer_id, created_by)
values ('00000000-0000-4000-8000-0000000035d1', gen_random_uuid(), '00000000-0000-4000-8000-0000000035f1',
        public.club_week_start('00000000-0000-4000-8000-0000000035f1', now() + interval '2 days'),
        'weekly', 'Bowling', now() + interval '2 days', now() + interval '2 days 2 hours',
        '00000000-0000-4000-8000-0000000035b1', '00000000-0000-4000-8000-0000000035b1');

select pg_temp.login('00000000-0000-4000-8000-0000000035a1');
select is(public.home_week('00000000-0000-4000-8000-0000000035f1') -> 'rsvp_pending' -> 0 ->> 'title',
  'Bowling', 'an unanswered event is waiting');
select public.set_rsvp('00000000-0000-4000-8000-0000000035d1', 'attending');
select is(jsonb_array_length(public.home_week('00000000-0000-4000-8000-0000000035f1') -> 'rsvp_pending'), 0,
  'answered events drop off');
select is(public.home_week('00000000-0000-4000-8000-0000000035f1') -> 'birthdays',
  jsonb_build_array(jsonb_build_object('user_id', '00000000-0000-4000-8000-0000000035b1', 'days', 3)),
  'Bob''s birthday in 3 days');

-- ------------------------------------------------------------------ search
select pg_temp.login('00000000-0000-4000-8000-0000000035b1');
select public.send_message(pg_temp.general(), 'Meet at Snekutis 50% off', null);
select public.send_message(pg_temp.general(), 'See you there', null);

select pg_temp.login('00000000-0000-4000-8000-0000000035a1');
select is((select count(*)::int from public.search_messages('00000000-0000-4000-8000-0000000035f1', 'snekutis')),
  1, 'finds a message, any case');
select is((select count(*)::int from public.search_messages('00000000-0000-4000-8000-0000000035f1', '%')),
  0, 'too short: nothing');
select is((select count(*)::int from public.search_messages('00000000-0000-4000-8000-0000000035f1', '0%')),
  1, '% is a plain character');
select is((select count(*)::int from public.search_messages('00000000-0000-4000-8000-0000000035f1', 'e_')),
  0, '_ is a plain character');
select pg_temp.login('00000000-0000-4000-8000-0000000035e1');
select is((select count(*)::int from public.search_messages('00000000-0000-4000-8000-0000000035f1', 'snekutis')),
  0, 'other clubs find nothing');

-- ------------------------------------------------------------------ pins
select pg_temp.login('00000000-0000-4000-8000-0000000035a1');
select public.set_message_pin((select id from public.search_messages('00000000-0000-4000-8000-0000000035f1', 'snekutis')), true);
select is((select pinned_by from public.chat_messages where body like 'Meet at%'),
  '00000000-0000-4000-8000-0000000035a1'::uuid, 'anyone can pin');
select pg_temp.login('00000000-0000-4000-8000-0000000035e1');
select throws_ok($$ select public.set_message_pin((select id from public.chat_messages where body like 'Meet at%' limit 1), false) $$,
  'P0001', null, 'outsiders can''t unpin');

select pg_temp.login('00000000-0000-4000-8000-0000000035b1');
select public.send_message(pg_temp.general(), 'pin ' || n, null) from generate_series(1, 5) n;
select public.set_message_pin(m.id, true)
  from public.chat_messages m where m.body like 'pin %' order by m.created_at;
select is((select count(*)::int from public.chat_messages
            where channel_id = pg_temp.general() and pinned_at is not null), 5, 'at most 5 pins');
select is((select pinned_at from public.chat_messages where body like 'Meet at%'), null,
  'the oldest pin dropped off');
select public.set_message_pin((select id from public.chat_messages where body = 'pin 5'), false);
select is((select pinned_at from public.chat_messages where body = 'pin 5'), null, 'unpinned');

-- ------------------------------------------------------------------ undo ending a status
select pg_temp.login('00000000-0000-4000-8000-0000000035a1');
select public.start_out('00000000-0000-4000-8000-0000000035f1', 'out', 'Bar Z', 120);
select public.end_out((select id from public.out_statuses where note = 'Bar Z'));
select pg_temp.login('00000000-0000-4000-8000-0000000035b1');
select throws_ok($$ select public.reopen_out((select id from public.out_statuses where note = 'Bar Z')) $$,
  'P0001', null, 'only the owner can bring it back');
select pg_temp.login('00000000-0000-4000-8000-0000000035a1');
select lives_ok($$ select public.reopen_out((select id from public.out_statuses where note = 'Bar Z')) $$,
  'Undo brings it back');
select is((select ended_at from public.out_statuses where note = 'Bar Z'), null, 'active again');

-- ------------------------------------------------------------------ stacked chat pushes
reset role;
delete from public.chat_read_states where user_id = '00000000-0000-4000-8000-0000000035a1';
select pg_temp.login('00000000-0000-4000-8000-0000000035a1');
select public.save_push_subscription('https://push.example/a35', 'BPkey', 'authkey', 'Test UA');
select pg_temp.login('00000000-0000-4000-8000-0000000035b1');
select public.send_message(pg_temp.general(), 'stack me', null);
reset role;
select matches((select title from public.notification_deliveries d
                  join public.chat_messages m on m.id = d.chat_message_id
                 where m.body = 'stack me' and d.user_id = '00000000-0000-4000-8000-0000000035a1'),
  '^General · [0-9]+ new messages$', 'more unread: the push says how many');
select ok((select d.body from public.notification_deliveries d
             join public.chat_messages m on m.id = d.chat_message_id
            where m.body = 'stack me' and d.user_id = '00000000-0000-4000-8000-0000000035a1')
          like '%
Bob: stack me', 'and lists the unread messages, the latest last');

-- ------------------------------------------------------------------ notification buttons
select is(public.count_label(150), '99+', 'big counts are capped');
-- "Same as last week" button: works for Ann, as Ann.
reset role;
delete from public.weekly_availability where week_id = pg_temp.week_id(0)
   and user_id = '00000000-0000-4000-8000-0000000035a1';
select is(public.run_push_action(public.new_push_action('00000000-0000-4000-8000-0000000035a1',
            'repeat_week', pg_temp.week_id(0))) ->> 'action', 'repeat_week', 'the button runs');
select is((select count(*)::int from public.weekly_availability where week_id = pg_temp.week_id(0)
            and user_id = '00000000-0000-4000-8000-0000000035a1'), 7, 'and fills in the week');
select is(public.run_push_action(public.new_push_action('00000000-0000-4000-8000-0000000035b1',
            'coming', (select id from public.out_statuses where note = 'Bar Z'))) ->> 'action',
  'coming', '"I''m coming" from a notification');

select * from finish();
rollback;
