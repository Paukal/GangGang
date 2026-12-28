-- pgTAP: opening a chat clears its notifications; one phone notification per chat; chats first.
begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(14);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000042a1', 'ann@cnu.test'),
  ('00000000-0000-4000-8000-0000000042b1', 'bob@cnu.test');
update public.profiles set first_name = 'Ann' where id = '00000000-0000-4000-8000-0000000042a1';
update public.profiles set first_name = 'Bob' where id = '00000000-0000-4000-8000-0000000042b1';
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-0000000042f1', 'CNU');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-0000000042f1');
insert into public.club_members (club_id, user_id, role, status, created_at) values
  ('00000000-0000-4000-8000-0000000042f1', '00000000-0000-4000-8000-0000000042a1', 'admin', 'active', now() - interval '1 day'),
  ('00000000-0000-4000-8000-0000000042f1', '00000000-0000-4000-8000-0000000042b1', 'member', 'active', now() - interval '1 day');
insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values
  ('00000000-0000-4000-8000-0000000042b1', 'https://push.example/cnu-b', 'k', 'a');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create temp table g as select id from public.chat_channels
 where club_id = '00000000-0000-4000-8000-0000000042f1' and slug = 'general';
grant select on g to authenticated;

-- An unrelated reminder first, then Ann writes twice and mentions Bob.
select public.enqueue_notifications('00000000-0000-4000-8000-0000000042f1',
  array['00000000-0000-4000-8000-0000000042b1']::uuid[], 'availability_open', 'Availability is open', '', '/availability', 'cnu-av');
select pg_temp.login('00000000-0000-4000-8000-0000000042a1');
select public.send_message((select id from g), 'one');
select public.send_message((select id from g), 'two');
select public.send_message((select id from g), 'hey @Bob', null, '[]', array['00000000-0000-4000-8000-0000000042b1']::uuid[]);
reset role;

select is((select collapse_key from public.notification_deliveries d
             join public.notifications n on n.id = d.notification_id where n.category = 'mention'),
  'chat:' || replace((select id from g)::text, '-', ''), 'a mention joins its chat''s phone notification');
select is((select group_label || ' ' || group_count from public.notification_deliveries
            where chat_message_id is not null order by group_count desc limit 1),
  'General 2', 'chat pushes carry the chat name and unread count');

-- (Both messages share a timestamp inside this test's transaction, so either order.)
select ok((select body from public.notification_deliveries
            where chat_message_id is not null order by group_count desc limit 1)
          in (E'Ann: one\nAnn: two', E'Ann: two\nAnn: one'),
  'several unread: the text lists them, one per line');
create temp table claimed as
  select public.claim_push_deliveries((select decrypted_secret from vault.decrypted_secrets where name = 'push_dispatch_secret')) as j;
select ok((select j -> 0 ->> 'collapse_key' from claimed) like 'chat:%'
          and (select j -> -1 ->> 'collapse_key' from claimed) = 'availability_open',
  'chat pushes leave the queue before other notifications');
select is((select (j -> 0 ->> 'group_label') from claimed), 'General', 'the dispatcher gets the chat name');
update public.notification_deliveries set status = 'pending', next_attempt_at = now();

-- Bob opens General.
select pg_temp.login('00000000-0000-4000-8000-0000000042b1');
select is((select count(*)::int from public.notifications where read_at is null), 2, 'two unread notifications');
select public.mark_channel_read((select id from g));
select is((select array_agg(category order by category) from public.notifications where read_at is null),
  array['availability_open'], 'opening the chat marks only its notifications read');
reset role;
select is((select count(*)::int from public.notification_deliveries
            where user_id = '00000000-0000-4000-8000-0000000042b1' and status = 'pending'), 1,
  'its unsent pushes are cancelled; the reminder still goes out');

-- Swiped away on the phone: the push's one-time link marks it read in the app.
update public.notifications set read_at = null where user_id = '00000000-0000-4000-8000-0000000042b1';
update public.notification_deliveries set status = 'pending', next_attempt_at = now()
 where user_id = '00000000-0000-4000-8000-0000000042b1';
create temp table claimed2 as
  select public.claim_push_deliveries((select decrypted_secret from vault.decrypted_secrets where name = 'push_dispatch_secret')) as j;
select ok((select bool_and(e ->> 'dismiss' ~ '^[0-9a-f]{48}$') from claimed2, jsonb_array_elements(j) e),
  'every push carries a "swiped away" link');
-- Dismiss a plain chat message push: the chat's notifications (the mention) are read, not the reminder.
select public.run_push_action((select e ->> 'dismiss' from claimed2, jsonb_array_elements(j) e
                                where e ->> 'collapse_key' like 'chat:%' limit 1));
select is((select array_agg(category order by category) from public.notifications
            where user_id = '00000000-0000-4000-8000-0000000042b1' and read_at is null),
  array['availability_open'], 'dismissing a chat notification marks that chat''s notifications read');
select public.run_push_action((select e ->> 'dismiss' from claimed2, jsonb_array_elements(j) e
                                where e ->> 'collapse_key' = 'availability_open'));
select is((select count(*)::int from public.notifications
            where user_id = '00000000-0000-4000-8000-0000000042b1' and read_at is null),
  0, 'dismissing any other notification marks it read');

-- A push reached the phone: its "reach" link records "phone connected", quietly.
select ok((select bool_and(e ->> 'reach' ~ '^[0-9a-f]{48}$') from claimed2, jsonb_array_elements(j) e),
  'every push carries a "phone connected" link');
select public.run_push_action((select e ->> 'reach' from claimed2, jsonb_array_elements(j) e limit 1));
select ok((select reachable_at > now() - interval '1 minute' from public.profiles
            where id = '00000000-0000-4000-8000-0000000042b1'), 'reaching the phone records phone connected');
select is((select count(*)::int from public.notifications
            where user_id = '00000000-0000-4000-8000-0000000042b1'), 2,
  'and creates no notification');

select * from finish();
rollback;
