-- pgTAP: chat permissions, unread counts, system posts, notification preferences,
-- push outbox (queueing, throttling, mute) and the dispatcher's claim/complete API.
begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(39);

-- Club: A admin, B and C members, D paused. E in another club.
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000007a1', 'a@chat.test', '{"full_name":"Ann Admin"}'),
  ('00000000-0000-4000-8000-0000000007b1', 'b@chat.test', '{"full_name":"Bob B"}'),
  ('00000000-0000-4000-8000-0000000007c1', 'c@chat.test', '{"full_name":"Cid C"}'),
  ('00000000-0000-4000-8000-0000000007d1', 'd@chat.test', '{"full_name":"Dee D"}'),
  ('00000000-0000-4000-8000-0000000007e1', 'e@chat.test', '{"full_name":"Eve E"}');
insert into public.clubs (id, name) values
  ('00000000-0000-4000-8000-00000000c0a1', 'Chat Club'),
  ('00000000-0000-4000-8000-00000000c0a9', 'Other Club');
insert into public.club_settings (club_id) values
  ('00000000-0000-4000-8000-00000000c0a1'), ('00000000-0000-4000-8000-00000000c0a9');
-- Members joined a while ago, so "unread since joining" doesn't depend on timing.
insert into public.club_members (club_id, user_id, role, status, created_at) values
  ('00000000-0000-4000-8000-00000000c0a1', '00000000-0000-4000-8000-0000000007a1', 'admin', 'active', now() - interval '1 day'),
  ('00000000-0000-4000-8000-00000000c0a1', '00000000-0000-4000-8000-0000000007b1', 'member', 'active', now() - interval '1 day'),
  ('00000000-0000-4000-8000-00000000c0a1', '00000000-0000-4000-8000-0000000007c1', 'member', 'active', now() - interval '1 day'),
  ('00000000-0000-4000-8000-00000000c0a1', '00000000-0000-4000-8000-0000000007d1', 'member', 'paused', now() - interval '1 day'),
  ('00000000-0000-4000-8000-00000000c0a9', '00000000-0000-4000-8000-0000000007e1', 'admin', 'active', now() - interval '1 day');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.ch(p_slug text) returns uuid language sql as $$
  select id from public.chat_channels where club_id = '00000000-0000-4000-8000-00000000c0a1' and slug = p_slug;
$$;
create function pg_temp.deliveries(p_user uuid) returns int language sql as $$
  select count(*)::int from public.notification_deliveries where user_id = p_user;
$$;
grant execute on function pg_temp.ch(text) to authenticated;

select is((select array_agg(slug order by position) from public.chat_channels
           where club_id = '00000000-0000-4000-8000-00000000c0a1'),
  array['general', 'weekly', 'announcements'], 'new clubs get the default channels');

-- Only C has a push subscription.
select pg_temp.login('00000000-0000-4000-8000-0000000007c1');
select public.save_push_subscription('https://push.example/c1', 'BPkey', 'authkey', 'Test UA');
select is((select count(*)::int from public.push_subscriptions), 1, 'member saves a push subscription');
select throws_ok($$ select auth from public.push_subscriptions $$, '42501', null,
  'subscription secrets are not readable by clients');

-- ---------------------------------------------------------------- messages
select pg_temp.login('00000000-0000-4000-8000-0000000007b1');
create temp table t (k text primary key, id uuid);
grant all on t to authenticated;
insert into t select 'm1', (public.send_message(pg_temp.ch('general'), '  Hello club!  ', '00000000-0000-4000-8000-0000000000f1')).id;
select is((select (public.send_message(pg_temp.ch('general'), 'Hello club!', '00000000-0000-4000-8000-0000000000f1')).id),
  (select id from t where k = 'm1'), 'retried send returns the same message');
select is((select body from public.chat_messages where id = (select id from t where k = 'm1')), 'Hello club!',
  'message is trimmed');
select throws_ok($$ select public.send_message(pg_temp.ch('general'), '   ') $$, 'P0001', null, 'empty messages are refused');
select throws_ok($$ select public.send_message(pg_temp.ch('announcements'), 'Hi all') $$, '42501', null,
  'members cannot post announcements');
select throws_ok($$ insert into public.chat_messages (channel_id, club_id, sender_id, body)
  values (pg_temp.ch('general'), '00000000-0000-4000-8000-00000000c0a1', '00000000-0000-4000-8000-0000000007b1', 'x') $$,
  '42501', null, 'direct inserts are not allowed');

reset role;
select is(pg_temp.deliveries('00000000-0000-4000-8000-0000000007c1'), 1, 'chat message queues a push for C (has a device)');
select is(pg_temp.deliveries('00000000-0000-4000-8000-0000000007a1'), 0, 'no push queued for members without devices');
select is((select title || ' | ' || url from public.notification_deliveries
           where user_id = '00000000-0000-4000-8000-0000000007c1'),
  'Bob wrote in General | /chat/general', 'push has sender, channel and link');
select is((select count(*)::int from public.notifications where category = 'chat_message'), 0,
  'chat messages are not stored as in-app notifications');

select pg_temp.login('00000000-0000-4000-8000-0000000007b1');
insert into t select 'm2', (public.send_message(pg_temp.ch('general'), 'Second message')).id;
reset role;
select is(pg_temp.deliveries('00000000-0000-4000-8000-0000000007c1'), 2, 'every message is pushed (no throttling)');

-- Unread counts
select pg_temp.login('00000000-0000-4000-8000-0000000007c1');
select is((select (c ->> 'unread')::int from jsonb_array_elements(public.chat_overview('00000000-0000-4000-8000-00000000c0a1')) c
           where c ->> 'slug' = 'general'), 2, 'overview shows unread count');
select is((select (c ->> 'unread')::int from jsonb_array_elements(public.chat_overview('00000000-0000-4000-8000-00000000c0a1')) c
           where c ->> 'slug' = 'general' and (c -> 'last_message' ->> 'sender_first_name') = 'Bob'), 2,
  'overview includes the last message');
select public.mark_channel_read(pg_temp.ch('general'));
select is((select (c ->> 'unread')::int from jsonb_array_elements(public.chat_overview('00000000-0000-4000-8000-00000000c0a1')) c
           where c ->> 'slug' = 'general'), 0, 'marking read clears the count');
select pg_temp.login('00000000-0000-4000-8000-0000000007b1');
select public.send_message(pg_temp.ch('general'), 'You there?');
reset role;
select is((select count(*)::int from public.notification_deliveries
            where user_id = '00000000-0000-4000-8000-0000000007c1' and status = 'skipped'
              and last_error = 'read in the app'), 2, 'reading the chat cancels its unsent pushes');
select ok((select d.next_attempt_at > now() + interval '30 seconds' from public.notification_deliveries d
             join public.chat_messages m on m.id = d.chat_message_id
            where d.user_id = '00000000-0000-4000-8000-0000000007c1' and m.body = 'You there?'),
  'someone who read the channel in the last 30 seconds: the push waits (sent only if still unread)');
select pg_temp.login('00000000-0000-4000-8000-0000000007c1');

-- Edit / delete
select throws_ok($$ select public.edit_message((select id from t where k = 'm1'), 'Hacked') $$, 'P0001',
  'Editing someone''s message costs 2 points. You have 0.',
  'editing others'' messages costs points (see 053)');
select throws_ok($$ select public.delete_message((select id from t where k = 'm1')) $$, '42501', null,
  'members cannot delete others'' messages');
select pg_temp.login('00000000-0000-4000-8000-0000000007b1');
select public.edit_message((select id from t where k = 'm1'), 'Hello everyone!');
select ok((select edited_at is not null and body = 'Hello everyone!' from public.chat_messages where id = (select id from t where k = 'm1')),
  'sender edits own message');
select pg_temp.login('00000000-0000-4000-8000-0000000007a1');
select public.delete_message((select id from t where k = 'm2'));
select ok((select deleted_at is not null and body = '' from public.chat_messages where id = (select id from t where k = 'm2')),
  'admin deletes a message; its text is removed');

-- Outsiders
select pg_temp.login('00000000-0000-4000-8000-0000000007e1');
select is((select count(*)::int from public.chat_messages where club_id = '00000000-0000-4000-8000-00000000c0a1'), 0,
  'other clubs cannot read messages');
select throws_ok($$ select public.send_message(pg_temp.ch('general'), 'Spam') $$, '42501', null,
  'other clubs cannot post');

-- ---------------------------------------------------------------- announcements
select pg_temp.login('00000000-0000-4000-8000-0000000007a1');
select public.send_message(pg_temp.ch('announcements'), 'Dues are due!');
reset role;
select is((select count(*)::int from public.notifications where category = 'announcement'), 2,
  'announcements notify active members except the sender');
select is(pg_temp.deliveries('00000000-0000-4000-8000-0000000007c1'), 4, 'announcement is pushed (via its notification)');

-- ---------------------------------------------------------------- mute & preferences
select pg_temp.login('00000000-0000-4000-8000-0000000007c1');
select public.set_channel_muted(pg_temp.ch('weekly'), true);
select pg_temp.login('00000000-0000-4000-8000-0000000007b1');
select public.send_message(pg_temp.ch('weekly'), 'Hike on Saturday?');
reset role;
select is(pg_temp.deliveries('00000000-0000-4000-8000-0000000007c1'), 4, 'muted channels send no push');

select pg_temp.login('00000000-0000-4000-8000-0000000007c1');
select public.set_notification_preference('event_created', false, true);
select public.set_notification_preference('event_cancelled', false, false);
select public.set_notification_preference('availability_open', true, false);
reset role;
select public.enqueue_notifications('00000000-0000-4000-8000-00000000c0a1', array['00000000-0000-4000-8000-0000000007c1'::uuid],
  'event_created', 'New', '', '/events', 'p1');
select public.enqueue_notifications('00000000-0000-4000-8000-00000000c0a1', array['00000000-0000-4000-8000-0000000007c1'::uuid],
  'event_cancelled', 'Gone', '', '/events', 'p2');
select public.enqueue_notifications('00000000-0000-4000-8000-00000000c0a1', array['00000000-0000-4000-8000-0000000007c1'::uuid],
  'availability_open', 'Open', '', '/availability', 'p3');
select ok((select read_at is not null from public.notifications where dedupe_key = 'p1'),
  'in-app off: stored as already read');
select is((select count(*)::int from public.notifications where dedupe_key = 'p2'), 0, 'both off: not stored');
select is((select array_agg(title order by title) from public.notification_deliveries
           where user_id = '00000000-0000-4000-8000-0000000007c1' and notification_id is not null),
  array['Announcement from Ann', 'New'], 'push follows the per-category push switch');

-- ---------------------------------------------------------------- system posts
select public.post_system_message('00000000-0000-4000-8000-00000000c0a1', 'nope', 'ignored');
insert into public.events (club_id, request_id, week_start, category, title, starts_at, location)
values ('00000000-0000-4000-8000-00000000c0a1', gen_random_uuid(),
        public.club_week_start('00000000-0000-4000-8000-00000000c0a1', now() + interval '2 days'),
        'trip', 'Kayaking', now() + interval '2 days', 'River');
select ok((select body like 'New event: Kayaking%' and payload ? 'url' and sender_id is null
           from public.chat_messages where channel_id = pg_temp.ch('general') and kind = 'system'),
  'trip events are announced in General');
select public.assign_organizer((public.ensure_week('00000000-0000-4000-8000-00000000c0a1',
  public.club_week_start('00000000-0000-4000-8000-00000000c0a1'))).id);
select is((select count(*)::int from public.chat_messages where channel_id = pg_temp.ch('weekly') and body like '%is organizing%'),
  1, 'organizer assignment is posted in the Meet channel');
select is((select count(*)::int from public.notification_deliveries d join public.chat_messages m on m.id = d.chat_message_id
           where m.kind = 'system'), 0, 'system posts are not pushed as chat');

-- ---------------------------------------------------------------- dispatcher API
select throws_ok($$ select public.claim_push_deliveries('wrong') $$, '42501', null, 'claim needs the Vault secret');
create temp table claimed as
  select public.claim_push_deliveries((select decrypted_secret from vault.decrypted_secrets where name = 'push_dispatch_secret')) as j;
select is((select jsonb_array_length(j) from claimed), 2, 'claim returns due deliveries');
select is((select j -> 0 -> 'subscriptions' -> 0 ->> 'endpoint' from claimed), 'https://push.example/c1',
  'claimed deliveries carry the subscriptions');
select public.complete_push_deliveries(
  (select decrypted_secret from vault.decrypted_secrets where name = 'push_dispatch_secret'),
  (select jsonb_agg(case when i = 0 then jsonb_build_object('id', e ->> 'id', 'sent', '["https://push.example/c1"]'::jsonb)
                         else jsonb_build_object('id', e ->> 'id', 'gone', '["https://push.example/c1"]'::jsonb, 'error', '410') end)
   from claimed, jsonb_array_elements(j) with ordinality as x(e, n), lateral (select n - 1 as i) ii));
select is((select array_agg(status order by status) from public.notification_deliveries
           where user_id = '00000000-0000-4000-8000-0000000007c1'),
  array['pending', 'sent', 'skipped', 'skipped', 'skipped'],
  'sent and gone results are recorded (the held one still waits)');
select is((select count(*)::int from public.push_subscriptions where user_id = '00000000-0000-4000-8000-0000000007c1'), 0,
  'gone subscriptions are deleted');

select pg_temp.login('00000000-0000-4000-8000-0000000007c1');
select throws_ok($$ select * from public.notification_deliveries $$, '42501', null, 'clients cannot read the outbox');

reset role;
select * from finish();
rollback;
