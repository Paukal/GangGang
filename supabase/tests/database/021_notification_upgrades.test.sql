-- pgTAP: quiet hours + digest, app-icon badge count, notification buttons, poll reminders,
-- birthdays and anniversaries, daily cleanup.
begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(26);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000021a1', 'a@up.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000021b1', 'b@up.test', '{"given_name":"Bob"}'),
  ('00000000-0000-4000-8000-0000000021c1', 'c@up.test', '{"given_name":"Cid"}'),
  ('00000000-0000-4000-8000-0000000021e1', 'e@up.test', '{"given_name":"Eve"}');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-0000000021f1', 'Up Club');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-0000000021f1');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000021f1', '00000000-0000-4000-8000-0000000021a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000021f1', '00000000-0000-4000-8000-0000000021b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000021f1', '00000000-0000-4000-8000-0000000021c1', 'member', 'active');
update public.club_members set created_at = now() - interval '1 day'
 where club_id = '00000000-0000-4000-8000-0000000021f1';
-- Everyone has a phone subscribed (pushes are only queued for subscribed people).
insert into public.push_subscriptions (user_id, endpoint, p256dh, auth)
select id, 'https://push.test/' || id, 'k', 'a' from auth.users where email like '%@up.test';

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.general() returns uuid language sql security definer as $$
  select id from public.chat_channels where club_id = '00000000-0000-4000-8000-0000000021f1' and slug = 'general'
$$;
grant execute on function pg_temp.general() to authenticated;

-- ---------------------------------------------------------------- quiet hours
select pg_temp.login('00000000-0000-4000-8000-0000000021e1');
select throws_ok($$ select public.set_quiet_hours(true, '22:00', '07:00', true) $$, '42501', null,
  'only club members set quiet hours');
select pg_temp.login('00000000-0000-4000-8000-0000000021b1');
select throws_ok($$ select public.set_quiet_hours(true, '22:00', '22:00', true) $$, 'P0001', null,
  'start and end must differ');
-- Bob: quiet the whole day, so "now" is inside it (00:00 → 23:59).
select lives_ok($$ select public.set_quiet_hours(true, '00:00', '23:59:59', true) $$, 'members set quiet hours');
select is((select quiet_enabled from public.push_settings), true, 'members read their own setting');

-- Ann writes 3 messages and mentions Bob once.
select pg_temp.login('00000000-0000-4000-8000-0000000021a1');
select public.send_message(pg_temp.general(), 'one');
select public.send_message(pg_temp.general(), 'two');
select public.send_message(pg_temp.general(), 'hey @Bob', null, '[]', array['00000000-0000-4000-8000-0000000021b1']::uuid[]);
reset role;
select is((select count(*)::int from public.notification_deliveries
            where user_id = '00000000-0000-4000-8000-0000000021b1' and status = 'held'), 2,
  'chat pushes wait during quiet hours');
select is((select status from public.notification_deliveries
            where user_id = '00000000-0000-4000-8000-0000000021b1'
              and notification_id in (select id from public.notifications where category = 'mention')), 'pending',
  'mentions still come through');
select is((select count(*)::int from public.notification_deliveries
            where user_id = '00000000-0000-4000-8000-0000000021c1' and status = 'pending'), 3,
  'people without quiet hours get them straight away');

-- Quiet hours end (switched off) → one summary.
update public.push_settings set quiet_enabled = false where user_id = '00000000-0000-4000-8000-0000000021b1';
select public.release_quiet_pushes();
select is((select count(*)::int from public.notification_deliveries
            where user_id = '00000000-0000-4000-8000-0000000021b1' and status = 'digested'), 2,
  'held pushes are folded into the summary');
select is((select title || ' | ' || body || ' | ' || url from public.notification_deliveries
            where user_id = '00000000-0000-4000-8000-0000000021b1' and collapse_key = 'digest'),
  'While you were asleep | 2 messages in General | /chat/general', 'one "While you were asleep" push');

-- ---------------------------------------------------------------- badge count
select set_config('request.jwt.claims', '', true);
-- Cid: 3 unread messages in General + 1 unread notification.
select public.enqueue_notifications('00000000-0000-4000-8000-0000000021f1',
  array['00000000-0000-4000-8000-0000000021c1']::uuid[], 'announcement', 'Hi', '', '/', 'up-test-1');
select is(public.badge_count('00000000-0000-4000-8000-0000000021c1'), 4, 'badge = unread messages + notifications');
select is((select auth.uid()), null::uuid, 'counting leaves no member identity behind');

-- ---------------------------------------------------------------- notification buttons
create temp table act on commit drop as
  select x ->> 'action' as action, x ->> 'token' as token, x ->> 'url' as url
    from public.notification_deliveries d,
         jsonb_array_elements(public.push_actions_for(d)) x
   where d.user_id = '00000000-0000-4000-8000-0000000021c1' and d.chat_message_id is not null
     and d.body = 'one';
select is((select array_agg(action order by action) from act), array['react', 'reply'],
  'chat pushes get 👍 and Reply');
select lives_ok($$ select public.run_push_action((select token from act where action = 'react')) $$,
  '👍 button runs');
select is((select emoji from public.chat_reactions r join public.chat_messages m on m.id = r.message_id
            where r.user_id = '00000000-0000-4000-8000-0000000021c1' and m.body = 'one'), '👍',
  'it reacts 👍 as that member');
select is((select url from act where action = 'reply'),
  '/chat/general?reply=' || (select id from public.chat_messages where body = 'one'),
  'Reply opens the chat replying to that message');
select throws_ok($$ select public.run_push_action('not-a-token') $$, 'P0001', null, 'unknown buttons do nothing');
select is((select auth.uid()), null::uuid, 'buttons leave no member identity behind');

-- Event buttons: Going / Can't go.
select pg_temp.login('00000000-0000-4000-8000-0000000021a1');
create temp table ev on commit drop as
  select (public.create_event('00000000-0000-4000-8000-0000000021f1', gen_random_uuid(), 'trip', 'Lake', '',
          now() + interval '3 days', null, 'Trakai', null, null)).id;
reset role;
create temp table ev_act on commit drop as
  select x ->> 'action' as action, x ->> 'token' as token
    from public.notification_deliveries d
    join public.notifications n on n.id = d.notification_id,
         jsonb_array_elements(public.push_actions_for(d)) x
   where d.user_id = '00000000-0000-4000-8000-0000000021c1' and n.category = 'event_created';
select is((select array_agg(action order by action) from ev_act), array['going', 'not_going'],
  'event pushes get Going and Can''t go');
select public.run_push_action((select token from ev_act where action = 'going'));
select is((select rsvp::text from public.event_attendance
            where event_id = (select id from ev) and user_id = '00000000-0000-4000-8000-0000000021c1'),
  'attending', 'Going sets the RSVP');

-- ---------------------------------------------------------------- poll reminder
update public.profiles set birthday = (now() at time zone 'Europe/Vilnius')::date - interval '30 years'
 where id = '00000000-0000-4000-8000-0000000021b1';
update public.club_members set member_since = (now() at time zone 'Europe/Vilnius')::date - interval '2 years'
 where user_id = '00000000-0000-4000-8000-0000000021c1';

insert into public.polls (id, club_id, channel_id, request_id, created_by, question, closes_at, created_at)
values ('00000000-0000-4000-8000-0000000021fa', '00000000-0000-4000-8000-0000000021f1', pg_temp.general(),
        gen_random_uuid(), '00000000-0000-4000-8000-0000000021a1', 'Where?', now() + interval '1 hour',
        now() - interval '5 hours');
insert into public.poll_options (id, poll_id, club_id, label, position)
values ('00000000-0000-4000-8000-0000000021fb', '00000000-0000-4000-8000-0000000021fa',
        '00000000-0000-4000-8000-0000000021f1', 'Here', 1);
insert into public.poll_votes (option_id, poll_id, club_id, user_id)
values ('00000000-0000-4000-8000-0000000021fb', '00000000-0000-4000-8000-0000000021fa',
        '00000000-0000-4000-8000-0000000021f1', '00000000-0000-4000-8000-0000000021b1');
select public.run_reminder_jobs('00000000-0000-4000-8000-0000000021f1', now());
select public.run_reminder_jobs('00000000-0000-4000-8000-0000000021f1', now());
select is((select array_agg(split_part(p.email, '@', 1) order by p.email) from public.notifications n
            join public.profiles p on p.id = n.user_id where n.category = 'poll_reminder'),
  array['a', 'c'], 'poll reminder goes once, only to people who haven''t voted');

-- ---------------------------------------------------------------- birthdays, anniversaries
create temp table at10 on commit drop as
  select (((now() at time zone 'Europe/Vilnius')::date + time '10:00') at time zone 'Europe/Vilnius') as t;
select public.run_reminder_jobs('00000000-0000-4000-8000-0000000021f1', (select t from at10));
select public.run_reminder_jobs('00000000-0000-4000-8000-0000000021f1', (select t from at10) + interval '1 hour');
select is((select array_agg(split_part(p.email, '@', 1) || ':' || n.title order by p.email)
             from public.notifications n join public.profiles p on p.id = n.user_id
            where n.dedupe_key like 'birthday%'),
  array['a:🎂 Today is Bob''s birthday', 'b:Happy birthday, Bob! 🎂', 'c:🎂 Today is Bob''s birthday'], 'birthday: everyone else is told, the person is wished well, once');
select is((select body from public.chat_messages where channel_id = pg_temp.general()
            and payload ->> 'celebration' = 'birthday'), '🎂 Today is Bob''s birthday! Happy birthday! 🎉',
  'birthday is posted in General');
select is((select title from public.notifications
            where user_id = '00000000-0000-4000-8000-0000000021a1' and dedupe_key like 'anniversary:%'),
  '🎉 Cid joined Up Club 2 years ago today', 'membership anniversaries are celebrated');
select ok(public.is_anniversary('2000-02-29', '2027-02-28') and not public.is_anniversary('2000-02-29', '2028-02-28'),
  '29 February birthdays count on 28 February in other years');

-- ---------------------------------------------------------------- cleanup
insert into public.notifications (club_id, user_id, category, title, dedupe_key, read_at, created_at) values
  ('00000000-0000-4000-8000-0000000021f1', '00000000-0000-4000-8000-0000000021a1', 'announcement', 'Old', 'up-old',
   now() - interval '100 days', now() - interval '100 days'),
  ('00000000-0000-4000-8000-0000000021f1', '00000000-0000-4000-8000-0000000021a1', 'announcement', 'Unread', 'up-unread',
   null, now() - interval '100 days');
insert into storage.objects (bucket_id, name, created_at) values
  ('chat-photos', '00000000-0000-4000-8000-0000000021f1/x/y/orphan.webp', now() - interval '2 days');
select public.run_cleanup();
select is((select array_agg(title order by title) from public.notifications where dedupe_key in ('up-old', 'up-unread')),
  array['Unread'], 'read notifications older than 90 days are deleted');
select is((select count(*)::int from public.storage_cleanup
            where name = '00000000-0000-4000-8000-0000000021f1/x/y/orphan.webp'), 1,
  'photos no message uses are queued for deletion');

select * from finish();
rollback;
