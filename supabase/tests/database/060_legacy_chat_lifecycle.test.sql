begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select plan(32);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000060a1', 'a@legacy.test'),
  ('00000000-0000-4000-8000-0000000060b1', 'b@legacy.test');
insert into public.clubs (id, name) values
  ('00000000-0000-4000-8000-0000000060f1', 'Legacy Club');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-0000000060f1');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000060f1', '00000000-0000-4000-8000-0000000060a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000060f1', '00000000-0000-4000-8000-0000000060b1', 'member', 'paused');
insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values
  ('00000000-0000-4000-8000-0000000060a1', 'https://push.example/legacy-a', 'k', 'a'),
  ('00000000-0000-4000-8000-0000000060b1', 'https://push.example/legacy-b', 'k', 'a');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create temp table ids (name text primary key, id uuid);
grant all on pg_temp.ids to authenticated;
create function pg_temp.id(p_name text) returns uuid language sql as $$
  select id from pg_temp.ids where name = p_name;
$$;
insert into pg_temp.ids values
  ('general', (select id from public.chat_channels
    where club_id = '00000000-0000-4000-8000-0000000060f1' and slug = 'general'));
create function pg_temp.file() returns text language sql as $$
  select '00000000-0000-4000-8000-0000000060f1/' || pg_temp.id('general')
      || '/00000000-0000-4000-8000-0000000060b1/a.mp4'
$$;
create function pg_temp.attach() returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('kind', 'video', 'duration', 5,
      'poster', 'data:image/jpeg;base64,abc=', 'path', pg_temp.file()))
$$;

-- Paused users can continue an existing share, but removal prevents new fixes.
select pg_temp.login('00000000-0000-4000-8000-0000000060b1');
insert into pg_temp.ids values ('loc', (public.send_location(pg_temp.id('general'), 10, 10, 5, 15)).id);
select lives_ok($$ select public.update_live_location(pg_temp.id('loc'), 11, 11) $$,
  'paused members can update an authorized live share');
reset role;
update public.club_members set status = 'former' where user_id = '00000000-0000-4000-8000-0000000060b1';
select pg_temp.login('00000000-0000-4000-8000-0000000060b1');
select is((select count(*)::int from public.chat_messages where id = pg_temp.id('loc')), 0,
  'my live shares cannot rediscover the row after club removal');
select throws_ok($$ select public.update_live_location(pg_temp.id('loc'), 12, 12) $$,
  'P0001', 'This live location has ended', 'club removal stops further updates');
select lives_ok($$ select public.stop_live_location(pg_temp.id('loc')) $$,
  'authors can still stop their own shares');
select pg_temp.login('00000000-0000-4000-8000-0000000060a1');
select is((select location->>'lat' from public.chat_messages where id = pg_temp.id('loc')),
  '11.000000', 'peers only have the last authorized fix');
select lives_ok($$ select public.delete_message(pg_temp.id('loc')) $$,
  'an admin can delete a location message');
select ok((select deleted_at is not null and location is null and live_until is null
           from public.chat_messages where id = pg_temp.id('loc')),
  'a fresh reader sees a stub without any coordinates or live deadline');

reset role;
update public.club_members set status = 'active' where user_id = '00000000-0000-4000-8000-0000000060b1';
select pg_temp.login('00000000-0000-4000-8000-0000000060a1');
insert into pg_temp.ids values ('priv', (public.create_channel('00000000-0000-4000-8000-0000000060f1',
  'Private testing', '', array['00000000-0000-4000-8000-0000000060b1']::uuid[])).id);
select pg_temp.login('00000000-0000-4000-8000-0000000060b1');
insert into pg_temp.ids values ('private-loc', (public.send_location(pg_temp.id('priv'), 10, 10, 5, 15)).id);
reset role;
update public.chat_channel_members set is_member = false
 where channel_id = pg_temp.id('priv') and user_id = '00000000-0000-4000-8000-0000000060b1';
select pg_temp.login('00000000-0000-4000-8000-0000000060b1');
select throws_ok($$ select public.update_live_location(pg_temp.id('private-loc'), 12, 12) $$,
  'P0001', 'This live location has ended', 'private channel removal stops further updates');
reset role;
update public.chat_channel_members set is_member = true
 where channel_id = pg_temp.id('priv') and user_id = '00000000-0000-4000-8000-0000000060b1';
update public.chat_channels set expires_at = now() - interval '1 minute' where id = pg_temp.id('priv');
select pg_temp.login('00000000-0000-4000-8000-0000000060b1');
select throws_ok($$ select public.update_live_location(pg_temp.id('private-loc'), 12, 12) $$,
  'P0001', 'This live location has ended', 'an expired channel rejects further updates before the channel cleanup job');
reset role;
update public.chat_channels set expires_at = null, is_archived = true where id = pg_temp.id('priv');
select pg_temp.login('00000000-0000-4000-8000-0000000060b1');
select throws_ok($$ select public.update_live_location(pg_temp.id('private-loc'), 12, 12) $$,
  'P0001', 'This live location has ended', 'an archived channel rejects further updates');

-- A shared file remains readable until its last message reference disappears.
insert into storage.objects (bucket_id, name) values ('chat-photos', pg_temp.file());
insert into pg_temp.ids values
  ('video1', (public.send_message(pg_temp.id('general'), 'caption 1', null, pg_temp.attach())).id),
  ('video2', (public.send_message(pg_temp.id('general'), 'caption 2', null, pg_temp.attach())).id);
select pg_temp.login('00000000-0000-4000-8000-0000000060a1');
select is((select count(*)::int from storage.objects where bucket_id = 'chat-photos' and name = pg_temp.file()), 1,
  'peers can sign a referenced legacy attachment');
select public.delete_message(pg_temp.id('video1'));
select ok((select deleted_at is not null and photos = '[]' and body = ''
           from public.chat_messages where id = pg_temp.id('video1')),
  'deletion removes the legacy caption, attachment path and poster from the visible row');
select is((select count(*)::int from storage.objects where bucket_id = 'chat-photos' and name = pg_temp.file()), 1,
  'the second visible message keeps a shared attachment readable');
reset role;
select is((select count(*)::int from public.storage_cleanup where bucket = 'chat-photos' and name = pg_temp.file()), 0,
  'the file stays out of the deletion queue while referenced');
select pg_temp.login('00000000-0000-4000-8000-0000000060a1');
select public.delete_message(pg_temp.id('video2'));
select is((select count(*)::int from storage.objects where bucket_id = 'chat-photos' and name = pg_temp.file()), 0,
  'the last deletion immediately denies new reads while the object still exists');
reset role;
select is((select count(*)::int from public.storage_cleanup where bucket = 'chat-photos' and name = pg_temp.file()), 1,
  'admin deletion durably queues the now-unreferenced file');
select pg_temp.login('00000000-0000-4000-8000-0000000060b1');
select throws_ok($$ select public.send_message(pg_temp.id('general'), 'use again', null, pg_temp.attach()) $$,
  'P0001', 'Photo not found', 'queued files cannot be attached again');

-- A timed message and a later normal message can carry the same attachment.
reset role;
delete from public.storage_cleanup where bucket = 'chat-photos' and name = pg_temp.file();
select pg_temp.login('00000000-0000-4000-8000-0000000060b1');
insert into pg_temp.ids values
  ('timed-video', (public.send_message(pg_temp.id('general'), 'temporary', null, pg_temp.attach(),
    p_expires_in => 60)).id),
  ('remaining-video', (public.send_message(pg_temp.id('general'), 'permanent', null, pg_temp.attach())).id);
reset role;
select is(public.expire_timed_messages(now() + interval '2 minutes'), 1, 'a due legacy attachment message expires');
select is((select count(*)::int from public.storage_cleanup where bucket = 'chat-photos' and name = pg_temp.file()), 0,
  'a hard delete leaves the shared attachment in place');
select pg_temp.login('00000000-0000-4000-8000-0000000060a1');
select is((select count(*)::int from storage.objects where bucket_id = 'chat-photos' and name = pg_temp.file()), 1,
  'the remaining message still has a readable attachment');
reset role;
delete from public.chat_messages where id = pg_temp.id('remaining-video');
select is((select count(*)::int from public.storage_cleanup where bucket = 'chat-photos' and name = pg_temp.file()), 1,
  'hard deletion of the last reference queues the file');

-- Direct-chat inbox and held deliveries never keep a second copy of text.
select pg_temp.login('00000000-0000-4000-8000-0000000060b1');
insert into pg_temp.ids values ('dm',
  (public.open_direct_chat('00000000-0000-4000-8000-0000000060f1', '00000000-0000-4000-8000-0000000060a1')).id);
insert into pg_temp.ids values ('dm1', (public.send_message(pg_temp.id('dm'), 'Leave the spare key in the garden')).id);
select pg_temp.login('00000000-0000-4000-8000-0000000060a1');
insert into pg_temp.ids values ('dm2', (public.send_message(pg_temp.id('dm'), 'I left it under the red pot',
  p_mentions => array['00000000-0000-4000-8000-0000000060b1']::uuid[], p_reply_to => pg_temp.id('dm1'))).id);
select public.set_reaction(pg_temp.id('dm1'), '👍');
select pg_temp.login('00000000-0000-4000-8000-0000000060b1');
select is((select body from public.notifications where dedupe_key = 'reply:' || pg_temp.id('dm2')),
  'Open the private chat to view the message.', 'private replies keep a notification without retaining text');
select is((select body from public.notifications where dedupe_key like 'reaction:' || pg_temp.id('dm1') || ':%'),
  'Open the private chat to view the message.', 'private reactions do not copy the original text');
select ok(not exists (select 1 from public.notifications where dedupe_key = 'mention:' || pg_temp.id('dm2')),
  'legacy private chats still exclude mentions');
reset role;
select is((select body from public.notification_deliveries where chat_message_id = pg_temp.id('dm1')),
  'Open the private chat to view the message.', 'ordinary direct pushes also avoid stale text copies');
update public.notification_deliveries set status = 'held'
 where notification_id in (select id from public.notifications where dedupe_key = 'reply:' || pg_temp.id('dm2'));
select is((select d.body from public.notification_deliveries d join public.notifications n on n.id = d.notification_id
            where d.status = 'held' and n.dedupe_key = 'reply:' || pg_temp.id('dm2')),
  'Open the private chat to view the message.', 'held private replies contain no plaintext preview');

select pg_temp.login('00000000-0000-4000-8000-0000000060b1');
insert into pg_temp.ids values ('sched', (public.schedule_message(pg_temp.id('dm'),
  'Scheduled private text', now() + interval '10 minutes')).id);
insert into pg_temp.ids values ('failed', (public.schedule_message(pg_temp.id('dm'),
  'Edit me later', now() + interval '4 hours')).id);
reset role;
update public.chat_scheduled_messages set status = 'failed' where id = pg_temp.id('failed');
select is(public.send_scheduled_messages(now() + interval '15 minutes'), 1, 'a due legacy DM still sends');
select is(public.expire_direct_messages(now() + interval '25 hours'), 3, 'all source messages expire');
select pg_temp.login('00000000-0000-4000-8000-0000000060b1');
select ok(not exists (select 1 from public.chat_messages where channel_id = pg_temp.id('dm')),
  'expired direct messages no longer appear in chat');
select is((select body from public.notifications where dedupe_key = 'reply:' || pg_temp.id('dm2')),
  'Open the private chat to view the message.', 'only the generic receipt survives source-message expiry');
select is((select body from public.chat_scheduled_messages where id = pg_temp.id('sched')),
  'Sent message', 'sent schedule receipt has no message text after source expiration');
select is((select body from public.chat_scheduled_messages where id = pg_temp.id('failed')),
  'Edit me later', 'failed schedule text is kept for review');

select * from finish();
rollback;
