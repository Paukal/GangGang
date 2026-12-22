-- pgTAP: voice and video calls. Starting rings the others, one active call per chat, only
-- people who can see the chat join, 8 at most, private chats end when one side hangs up or
-- declines, unanswered calls become "Missed call", silent participants are dropped.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(38);

-- A admin, B and C members, P paused, E in another club.
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000030a1', 'a@call.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000030b1', 'b@call.test', '{"given_name":"Bob"}'),
  ('00000000-0000-4000-8000-0000000030c1', 'c@call.test', '{"given_name":"Cid"}'),
  ('00000000-0000-4000-8000-0000000030d1', 'p@call.test', '{"given_name":"Pat"}'),
  ('00000000-0000-4000-8000-0000000030e1', 'e@call.test', '{"given_name":"Eve"}');
insert into public.clubs (id, name) values
  ('00000000-0000-4000-8000-0000000030f1', 'Call Club'),
  ('00000000-0000-4000-8000-0000000030f9', 'Other Club');
insert into public.club_settings (club_id) values
  ('00000000-0000-4000-8000-0000000030f1'), ('00000000-0000-4000-8000-0000000030f9');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000030f1', '00000000-0000-4000-8000-0000000030a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000030f1', '00000000-0000-4000-8000-0000000030b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000030f1', '00000000-0000-4000-8000-0000000030c1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000030f1', '00000000-0000-4000-8000-0000000030d1', 'member', 'paused'),
  ('00000000-0000-4000-8000-0000000030f9', '00000000-0000-4000-8000-0000000030e1', 'admin', 'active');
insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values
  ('00000000-0000-4000-8000-0000000030c1', 'https://push.example/c30', 'k', 'a');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create temp table t (k text primary key, id uuid);
grant all on t to authenticated;

-- Private chat B–C; B calls C (video).
select pg_temp.login('00000000-0000-4000-8000-0000000030b1');
insert into t select 'dm', id from public.open_direct_chat('00000000-0000-4000-8000-0000000030f1', '00000000-0000-4000-8000-0000000030c1');
insert into t select 'c1', id from public.start_call((select id from t where k = 'dm'), true);
select ok((select video from public.calls where id = (select id from t where k = 'c1')), 'B starts a video call with C');
select is((select id from public.start_call((select id from t where k = 'dm'), false)),
  (select id from t where k = 'c1'), 'one active call per chat: starting again returns it');

reset role;
select is((select title from public.notifications where dedupe_key = 'call:' || (select id from t where k = 'c1')),
  '📞 Bob is calling', 'C is rung, titled with the caller');
select is((select collapse_key from public.notification_deliveries d join public.notifications n on n.id = d.notification_id
            where n.dedupe_key = 'call:' || (select id from t where k = 'c1')),
  'call', 'and it goes out as a push');
select is((select count(*)::int from public.notifications
            where dedupe_key = 'call:' || (select id from t where k = 'c1') and user_id = '00000000-0000-4000-8000-0000000030b1'),
  0, 'the caller isn''t rung');

-- Only people who can see the chat.
select pg_temp.login('00000000-0000-4000-8000-0000000030a1');
select throws_ok($$ select public.join_call((select id from t where k = 'c1')) $$,
  'P0002', 'Call not found', 'admins can''t join other people''s private calls');
select is((select count(*)::int from public.calls where id = (select id from t where k = 'c1')), 0, 'or see them');
select pg_temp.login('00000000-0000-4000-8000-0000000030e1');
select throws_ok($$ select public.start_call((select id from t where k = 'dm')) $$,
  'P0002', 'Chat not found', 'other clubs can''t call into the chat');

-- C answers; the call is live. B hangs up: a private call ends.
select pg_temp.login('00000000-0000-4000-8000-0000000030c1');
select ok(not public.can_use_call_topic('call-signal:' || (select id from t where k = 'c1') || ':' || auth.uid()),
  'participants need to finish admission before subscribing');
select throws_ok($$ select public.send_call_signal((select id from t where k = 'c1'), '{"type":"join"}') $$,
  '42501', 'You are not in this call', 'a recipient cannot publish before joining');
select ok((select answered_at from public.join_call((select id from t where k = 'c1'))) is not null, 'C answers');
select ok(public.call_heartbeat((select id from t where k = 'c1')), 'heartbeat keeps it going');
select ok(public.can_use_call_topic('call-signal:' || (select id from t where k = 'c1') || ':' || auth.uid()),
  'an admitted participant can subscribe to their own topic');
select ok(not public.can_use_call_topic('call-signal:' || (select id from t where k = 'c1') || ':00000000-0000-4000-8000-0000000030b1'),
  'an admitted participant cannot subscribe to another recipient topic');
select lives_ok($$ select public.send_call_signal((select id from t where k = 'c1'), '{"type":"media","mic":true,"cam":false}') $$,
  'an admitted participant can publish well-formed media state');
reset role;
select is((select payload->>'from' from realtime.messages
    where topic = 'call-signal:' || (select id from t where k = 'c1') || ':00000000-0000-4000-8000-0000000030b1'
      and event = 'signal'),
  '00000000-0000-4000-8000-0000000030c1', 'the relay binds the signal sender to the session identity');
select pg_temp.login('00000000-0000-4000-8000-0000000030b1');
select public.leave_call((select id from t where k = 'c1'));
select ok((select ended_at from public.calls where id = (select id from t where k = 'c1')) is not null,
  'one side hanging up ends a private call');
select alike((select body from public.chat_messages where payload ->> 'call_id' = (select id::text from t where k = 'c1')),
  '🎥 Video call · % min', 'the chat gets "Video call · N min"');
select throws_ok($$ select public.join_call((select id from t where k = 'c1')) $$,
  'P0001', 'This call has ended', 'an ended call can''t be joined');

-- Declined.
insert into t select 'c2', id from public.start_call((select id from t where k = 'dm'));
select pg_temp.login('00000000-0000-4000-8000-0000000030c1');
select public.leave_call((select id from t where k = 'c2'), true);
select is((select body from public.chat_messages where payload ->> 'call_id' = (select id::text from t where k = 'c2')),
  '📞 Call declined', 'declining ends it: "Call declined"');

-- Unanswered for a minute: "Missed call", and C gets a missed-call notification.
select pg_temp.login('00000000-0000-4000-8000-0000000030b1');
insert into t select 'c3', id from public.start_call((select id from t where k = 'dm'));
reset role;
update public.calls set created_at = now() - interval '2 minutes' where id = (select id from t where k = 'c3');
select public.sweep_calls();
select is((select body from public.chat_messages where payload ->> 'call_id' = (select id::text from t where k = 'c3')),
  '📞 Missed call', 'nobody answered: "Missed call"');
select is((select title from public.notifications where dedupe_key = 'call-missed:' || (select id from t where k = 'c3')),
  'Missed call from Bob', 'C is told about the missed call');

-- Group call in a channel; silent participants are dropped and the empty call ends.
select pg_temp.login('00000000-0000-4000-8000-0000000030a1');
insert into t select 'ch', id from public.create_channel('00000000-0000-4000-8000-0000000030f1', 'Hangout', null, null, null);
insert into t select 'g', id from public.start_call((select id from t where k = 'ch'),
  p_admission_id => '00000000-0000-4000-8000-0000000030f0');
select is((select admission_id from public.call_participants
    where call_id = (select id from t where k = 'g') and user_id = auth.uid()),
  '00000000-0000-4000-8000-0000000030f0'::uuid, 'the creator receives a scoped admission');
select pg_temp.login('00000000-0000-4000-8000-0000000030c1');
select lives_ok($$ select public.join_call((select id from t where k = 'g')) $$, 'members join a channel call');
select pg_temp.login('00000000-0000-4000-8000-0000000030b1');
select lives_ok($$ select public.join_call((select id from t where k = 'g')) $$, 'a third person joins too');
select public.leave_call((select id from t where k = 'g'));
select ok((select ended_at from public.calls where id = (select id from t where k = 'g')) is null,
  'a group call goes on when one person leaves');
select public.join_call((select id from t where k = 'g'), '00000000-0000-4000-8000-0000000030f2');
select is((select id from public.start_call((select id from t where k = 'ch'),
    p_admission_id => '00000000-0000-4000-8000-0000000030f3')),
  (select id from t where k = 'g'), 'starting a call can rejoin the existing group');
select public.leave_call((select id from t where k = 'g'),
  p_admission_id => '00000000-0000-4000-8000-0000000030f2', p_notify_peers => true);
select ok(public.call_heartbeat((select id from t where k = 'g')), 'an old hang-up leaves the new admission intact');
select public.leave_call((select id from t where k = 'g'));
select ok(public.call_heartbeat((select id from t where k = 'g')), 'an old client cannot leave a scoped admission');
select public.send_call_signal((select id from t where k = 'g'), '{"type":"bye"}');
reset role;
select is((select count(*)::int from realtime.messages
    where topic = 'call-signal:' || (select id from t where k = 'g') || ':00000000-0000-4000-8000-0000000030a1'
      and payload->>'type' = 'bye'), 0, 'neither stale hang-up path signals a departure to peers');
select pg_temp.login('00000000-0000-4000-8000-0000000030b1');
select public.leave_call((select id from t where k = 'g'),
  p_admission_id => '00000000-0000-4000-8000-0000000030f3', p_notify_peers => true);
select ok(not public.call_heartbeat((select id from t where k = 'g')), 'the current admission can leave');
reset role;
select is((select count(*)::int from realtime.messages
    where topic = 'call-signal:' || (select id from t where k = 'g') || ':00000000-0000-4000-8000-0000000030a1'
      and payload->>'type' = 'bye'), 1, 'the current hang-up notifies peers once');
select pg_temp.login('00000000-0000-4000-8000-0000000030d1');
select throws_ok($$ select public.join_call((select id from t where k = 'g')) $$,
  '42501', 'Only active members can call', 'paused members can''t join');

select ok(not public.can_use_call_topic('call-signal:' || (select id from t where k = 'g') || ':' || auth.uid()),
  'paused members cannot subscribe to group signaling');
reset role;
update public.club_members set status = 'paused' where user_id = '00000000-0000-4000-8000-0000000030c1';
select pg_temp.login('00000000-0000-4000-8000-0000000030c1');
select ok(not public.call_heartbeat((select id from t where k = 'g')), 'an ineligible participant cannot extend their admission');
select ok(not public.can_use_call_topic('call-signal:' || (select id from t where k = 'g') || ':' || auth.uid()),
  'existing participant rows do not outlive an account membership change');
reset role;
update public.call_participants set heartbeat_at = now() - interval '2 minutes'
where call_id = (select id from t where k = 'g');
select public.sweep_calls();
select ok((select ended_at from public.calls where id = (select id from t where k = 'g')) is not null,
  'silent participants are dropped and the empty call ends');

-- Full: 8 people. The ninth member must be eligible to test the cap.
update public.club_members set status = 'active' where user_id = '00000000-0000-4000-8000-0000000030c1';
insert into public.calls (id, club_id, channel_id, started_by)
values ('00000000-0000-4000-8000-0000000030aa', '00000000-0000-4000-8000-0000000030f1',
        (select id from t where k = 'ch'), '00000000-0000-4000-8000-0000000030a1');
insert into auth.users (id, email)
select ('00000000-0000-4000-8000-0000000031' || lpad(i::text, 2, '0'))::uuid, 'x' || i || '@call.test'
from generate_series(1, 8) i;
insert into public.call_participants (call_id, user_id, club_id)
select '00000000-0000-4000-8000-0000000030aa', ('00000000-0000-4000-8000-0000000031' || lpad(i::text, 2, '0'))::uuid,
       '00000000-0000-4000-8000-0000000030f1'
from generate_series(1, 8) i;
select pg_temp.login('00000000-0000-4000-8000-0000000030c1');
select throws_ok($$ select public.join_call('00000000-0000-4000-8000-0000000030aa') $$,
  'P0001', 'This call is full (8 people)', 'at most 8 people in a call');

select * from finish();
rollback;
