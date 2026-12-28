-- pgTAP: private channels (who sees what, pushes, managing members), protected club
-- channels, and temporary channels (notice, deletion, photo cleanup queue).
begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(30);

-- Club: A admin, B and C members (C joined long ago). E elsewhere.
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000014a1', 'a@priv.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000014b1', 'b@priv.test', '{"given_name":"Bob"}'),
  ('00000000-0000-4000-8000-0000000014c1', 'c@priv.test', '{"given_name":"Cid"}'),
  ('00000000-0000-4000-8000-0000000014e1', 'e@priv.test', '{"given_name":"Eve"}');
insert into public.clubs (id, name) values
  ('00000000-0000-4000-8000-0000000014f1', 'Private Club'),
  ('00000000-0000-4000-8000-0000000014f9', 'Other Club');
insert into public.club_settings (club_id) values
  ('00000000-0000-4000-8000-0000000014f1'), ('00000000-0000-4000-8000-0000000014f9');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000014f1', '00000000-0000-4000-8000-0000000014a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000014f1', '00000000-0000-4000-8000-0000000014b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000014f1', '00000000-0000-4000-8000-0000000014c1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000014f9', '00000000-0000-4000-8000-0000000014e1', 'admin', 'active');
-- Everyone has a device, so pushes are queued.
insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values
  ('00000000-0000-4000-8000-0000000014a1', 'https://push.example/a', 'k', 'a'),
  ('00000000-0000-4000-8000-0000000014b1', 'https://push.example/b', 'k', 'a'),
  ('00000000-0000-4000-8000-0000000014c1', 'https://push.example/c', 'k', 'a');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.ch(p_slug text) returns uuid language sql security definer as $$
  select id from public.chat_channels where club_id = '00000000-0000-4000-8000-0000000014f1' and slug = p_slug
$$;
grant execute on function pg_temp.ch(text) to authenticated;
create function pg_temp.pushes(p_user uuid, p_channel uuid) returns int language sql security definer as $$
  select count(*)::int from public.notification_deliveries d join public.chat_messages m on m.id = d.chat_message_id
   where d.user_id = p_user and m.channel_id = p_channel
$$;

-- ---------------------------------------------------------------- creating
select pg_temp.login('00000000-0000-4000-8000-0000000014b1');
select lives_ok($$ select public.create_channel('00000000-0000-4000-8000-0000000014f1', 'Ski trip', 'Planning',
                                                array['00000000-0000-4000-8000-0000000014a1']::uuid[]) $$,
  'any member creates a private channel');
select is((select visibility from public.chat_channels where id = pg_temp.ch('ski-trip')), 'members', 'it is private');
select is((select array_agg(user_id order by user_id) from public.chat_channel_members
           where channel_id = pg_temp.ch('ski-trip') and is_member),
  array['00000000-0000-4000-8000-0000000014a1', '00000000-0000-4000-8000-0000000014b1']::uuid[],
  'the creator is always a member');
select public.send_message(pg_temp.ch('ski-trip'), 'Who has skis?');

-- ---------------------------------------------------------------- who sees it
select pg_temp.login('00000000-0000-4000-8000-0000000014c1');
select is((select count(*)::int from public.chat_channels where slug = 'ski-trip'), 0, 'non-members don''t see the channel');
select is((select count(*)::int from public.chat_messages where body = 'Who has skis?'), 0, 'or its messages');
select ok(not exists (select 1 from jsonb_array_elements(public.chat_overview('00000000-0000-4000-8000-0000000014f1')) c
                      where c ->> 'slug' = 'ski-trip'), 'or in the channel list');
select throws_ok($$ select public.send_message((select id from public.chat_channels c2 where false), 'x') $$,
  '42501', null, 'unknown channels are refused');
select ok(not public.can_use_typing_topic('typing:' || pg_temp.ch('ski-trip')), 'no typing topic for non-members');
select ok(not public.can_access_chat_photo('00000000-0000-4000-8000-0000000014f1/' || pg_temp.ch('ski-trip')
                                           || '/00000000-0000-4000-8000-0000000014c1/x.webp', false),
  'no photo access for non-members');
select throws_ok(format($$ select public.send_message(%L, 'let me in') $$, pg_temp.ch('ski-trip')),
  '42501', null, 'non-members cannot post');

select pg_temp.login('00000000-0000-4000-8000-0000000014a1');
select is((select count(*)::int from public.chat_messages where body = 'Who has skis?'), 1, 'admins see it');

reset role;
select is(pg_temp.pushes('00000000-0000-4000-8000-0000000014a1', pg_temp.ch('ski-trip')), 1, 'members get pushes');
select is(pg_temp.pushes('00000000-0000-4000-8000-0000000014c1', pg_temp.ch('ski-trip')), 0, 'non-members get none');

-- Admin pushes only when picked: make a channel without A.
select pg_temp.login('00000000-0000-4000-8000-0000000014b1');
select public.create_channel('00000000-0000-4000-8000-0000000014f1', 'Gift for Ann', '',
                             array['00000000-0000-4000-8000-0000000014c1']::uuid[]);
select public.send_message(pg_temp.ch('gift-for-ann'), 'Ideas?');
reset role;
select is(pg_temp.pushes('00000000-0000-4000-8000-0000000014a1', pg_temp.ch('gift-for-ann')), 0,
  'admins see private channels but get no pushes unless picked');

-- ---------------------------------------------------------------- managing members
select pg_temp.login('00000000-0000-4000-8000-0000000014c1');
select throws_ok(format($$ select public.set_channel_access(%L, null) $$, pg_temp.ch('ski-trip')),
  '42501', null, 'members who didn''t create it cannot change it');

select pg_temp.login('00000000-0000-4000-8000-0000000014a1');
select lives_ok(format($$ select public.set_channel_access(%L, array[%L, %L]::uuid[]) $$, pg_temp.ch('ski-trip'),
                       '00000000-0000-4000-8000-0000000014b1', '00000000-0000-4000-8000-0000000014c1'),
  'admins change the members');
select pg_temp.login('00000000-0000-4000-8000-0000000014c1');
select is((select count(*)::int from public.chat_messages where body = 'Who has skis?'), 1,
  'added members see the history');

select pg_temp.login('00000000-0000-4000-8000-0000000014b1');
select lives_ok(format($$ select public.set_channel_access(%L, array[%L]::uuid[]) $$, pg_temp.ch('ski-trip'),
                       '00000000-0000-4000-8000-0000000014a1'),
  'the creator can change members (and stays in)');
select pg_temp.login('00000000-0000-4000-8000-0000000014c1');
select is((select count(*)::int from public.chat_channels where slug = 'ski-trip'), 0, 'removed members lose access');

select pg_temp.login('00000000-0000-4000-8000-0000000014b1');
select lives_ok(format($$ select public.set_channel_access(%L, null) $$, pg_temp.ch('ski-trip')), 'back to everyone');
select pg_temp.login('00000000-0000-4000-8000-0000000014c1');
select is((select count(*)::int from public.chat_channels where slug = 'ski-trip'), 1, 'everyone sees it again');

-- ---------------------------------------------------------------- protected channels
select pg_temp.login('00000000-0000-4000-8000-0000000014a1');
select throws_ok(format($$ select public.set_channel_access(%L, array[%L]::uuid[]) $$, pg_temp.ch('general'),
                        '00000000-0000-4000-8000-0000000014a1'),
  'P0001', null, 'club channels can''t be made private');
select throws_ok(format($$ select public.set_channel_expiry(%L, 3) $$, pg_temp.ch('weekly')),
  'P0001', null, 'or temporary');

-- ---------------------------------------------------------------- temporary
select pg_temp.login('00000000-0000-4000-8000-0000000014b1');
select throws_ok($$ select public.create_channel('00000000-0000-4000-8000-0000000014f1', 'Too long', '', null, 400) $$,
  'P0001', null, '1–365 days');
select lives_ok($$ select public.create_channel('00000000-0000-4000-8000-0000000014f1', 'Party', '', null, 3) $$,
  'temporary channel created');
select ok((select expires_at between now() + interval '71 hours' and now() + interval '73 hours'
           from public.chat_channels where id = pg_temp.ch('party')), 'expires in 3 days');

reset role;
-- A photo in it, so its file should be queued for cleanup.
set local storage.allow_delete_query = 'true';
insert into storage.objects (bucket_id, name, owner_id)
values ('chat-photos', '00000000-0000-4000-8000-0000000014f1/' || pg_temp.ch('party') || '/00000000-0000-4000-8000-0000000014b1/p.webp',
        '00000000-0000-4000-8000-0000000014b1');

select public.run_channel_expiry(now() + interval '2 days 12 hours');
select is((select count(*)::int from public.chat_messages
           where channel_id = pg_temp.ch('party') and kind = 'system' and body like 'This temporary channel will be deleted%'), 1,
  'a notice is posted a day before');
select public.run_channel_expiry(now() + interval '2 days 13 hours');
select is((select count(*)::int from public.chat_messages
           where channel_id = pg_temp.ch('party') and kind = 'system'), 1, 'only once');

select is(public.run_channel_expiry(now() + interval '3 days 1 minute'), 1, 'expired channels are deleted');
select is((select count(*)::int from public.storage_cleanup where name like '%/p.webp'), 1,
  'their photo files are queued for removal');

select * from finish();
rollback;
