-- pgTAP: daily "You missed N messages" push at 18:00 for members away for 24 hours.
begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(9);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000022a1', 'a@miss.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000022b1', 'b@miss.test', '{"given_name":"Bob"}'),
  ('00000000-0000-4000-8000-0000000022c1', 'c@miss.test', '{"given_name":"Cid"}'),
  ('00000000-0000-4000-8000-0000000022d1', 'd@miss.test', '{"given_name":"Dan"}');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-0000000022f1', 'Miss Club');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-0000000022f1');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000022f1', '00000000-0000-4000-8000-0000000022a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000022f1', '00000000-0000-4000-8000-0000000022b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000022f1', '00000000-0000-4000-8000-0000000022c1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000022f1', '00000000-0000-4000-8000-0000000022d1', 'member', 'active');
update public.club_members set created_at = now() - interval '3 days'
 where club_id = '00000000-0000-4000-8000-0000000022f1';
insert into public.push_subscriptions (user_id, endpoint, p256dh, auth)
select id, 'https://push.test/' || id, 'k', 'a' from auth.users where email like '%@miss.test';

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.channel(p_slug text) returns uuid language sql security definer as $$
  select id from public.chat_channels where club_id = '00000000-0000-4000-8000-0000000022f1' and slug = p_slug
$$;
grant execute on function pg_temp.channel(text) to authenticated;
-- A Vilnius time today, as an instant.
create function pg_temp.at(p_time time) returns timestamptz language sql as $$
  select ((now() at time zone 'Europe/Vilnius')::date + p_time) at time zone 'Europe/Vilnius'
$$;

-- Ann writes 2 messages in General, 1 in Meet, and 1 private message to Bob.
select pg_temp.login('00000000-0000-4000-8000-0000000022a1');
select public.send_message(pg_temp.channel('general'), 'one');
select public.send_message(pg_temp.channel('general'), 'two');
select public.send_message(pg_temp.channel('weekly'), 'three');
select public.send_message((public.open_direct_chat('00000000-0000-4000-8000-0000000022f1',
                                                    '00000000-0000-4000-8000-0000000022b1')).id, 'psst');
reset role;
-- Bob and Cid away for 2 days, Dan was here an hour ago; Cid muted Meet.
-- Times relative to today's 18:30 run, so the test doesn't depend on the clock.
update public.profiles set last_seen_at = pg_temp.at('18:30') - interval '2 days'
 where id in ('00000000-0000-4000-8000-0000000022b1', '00000000-0000-4000-8000-0000000022c1');
update public.profiles set last_seen_at = pg_temp.at('18:00')
 where id = '00000000-0000-4000-8000-0000000022d1';
insert into public.chat_channel_members (channel_id, user_id, muted)
values (pg_temp.channel('weekly'), '00000000-0000-4000-8000-0000000022c1', true)
on conflict (channel_id, user_id) do update set muted = true;
-- Cid read nothing, Ann is the sender (nothing unread for her). Clear the normal chat pushes
-- and the test login, as cron has neither.
select set_config('request.jwt.claims', '', true);
delete from public.notification_deliveries where club_id = '00000000-0000-4000-8000-0000000022f1';

select is(public.run_missed_messages('00000000-0000-4000-8000-0000000022f1', pg_temp.at('17:59')), 0,
  'nothing before 18:00');
select is(public.run_missed_messages('00000000-0000-4000-8000-0000000022f1', pg_temp.at('18:30')), 2,
  'at 18:00: one push each for the two people away');
select is((select title || ' | ' || body || ' | ' || url from public.notification_deliveries
            where user_id = '00000000-0000-4000-8000-0000000022b1' and collapse_key = 'missed'),
  'You missed 4 messages | In General, Meet and from Ann | /chat',
  'it counts and names the chats, private ones by person');
select is((select title || ' | ' || body from public.notification_deliveries
            where user_id = '00000000-0000-4000-8000-0000000022c1' and collapse_key = 'missed'),
  'You missed 2 messages | In General',
  'muted channels and other people''s private chats are left out');
select is((select count(*)::int from public.notification_deliveries
            where user_id in ('00000000-0000-4000-8000-0000000022a1', '00000000-0000-4000-8000-0000000022d1')),
  0, 'nothing for people active in the last 24 hours or without unread messages');
select is(public.run_missed_messages('00000000-0000-4000-8000-0000000022f1', pg_temp.at('19:00')), 0,
  'once a day');
select is((select request.jwt_claims from (select current_setting('request.jwt.claims', true) as jwt_claims) request),
  '', 'no member identity is left behind');

-- Bob turns it off; next day nothing.
insert into public.notification_preferences (user_id, category, in_app, push)
values ('00000000-0000-4000-8000-0000000022b1', 'missed_messages', true, false);
delete from public.notification_deliveries where club_id = '00000000-0000-4000-8000-0000000022f1';
-- Next day Dan has been away 24 hours too.
select is(public.run_missed_messages('00000000-0000-4000-8000-0000000022f1', pg_temp.at('18:30') + interval '1 day'), 2,
  'next day it runs again');
select is((select count(*)::int from public.notification_deliveries
            where user_id = '00000000-0000-4000-8000-0000000022b1'), 0,
  'the switch in Notification settings turns it off');

select * from finish();
rollback;
