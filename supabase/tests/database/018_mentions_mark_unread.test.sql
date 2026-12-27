-- pgTAP: @mentions and "Mark as unread".
begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(13);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000018a1', 'a@mention.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000018b1', 'b@mention.test', '{"given_name":"Bob"}'),
  ('00000000-0000-4000-8000-0000000018c1', 'c@mention.test', '{"given_name":"Cid"}'),
  ('00000000-0000-4000-8000-0000000018e1', 'e@mention.test', '{"given_name":"Eve"}');
insert into public.clubs (id, name) values
  ('00000000-0000-4000-8000-0000000018f1', 'Mention Club'),
  ('00000000-0000-4000-8000-0000000018f9', 'Other Club');
insert into public.club_settings (club_id) values
  ('00000000-0000-4000-8000-0000000018f1'), ('00000000-0000-4000-8000-0000000018f9');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000018f1', '00000000-0000-4000-8000-0000000018a1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000018f1', '00000000-0000-4000-8000-0000000018b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000018f1', '00000000-0000-4000-8000-0000000018c1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000018f9', '00000000-0000-4000-8000-0000000018e1', 'admin', 'active');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.ch(p_slug text) returns uuid language sql security definer as $$
  select id from public.chat_channels where club_id = '00000000-0000-4000-8000-0000000018f1' and slug = p_slug
$$;
grant execute on function pg_temp.ch(text) to authenticated;

create function pg_temp.unread(p_slug text) returns int language sql as $$
  select (x ->> 'unread')::int from jsonb_array_elements(public.chat_overview('00000000-0000-4000-8000-0000000018f1')) x
   where x ->> 'slug' = p_slug
$$;
grant execute on function pg_temp.unread(text) to authenticated;

-- Bob mutes General; Ann mentions Bob, Eve (other club) and herself.
select pg_temp.login('00000000-0000-4000-8000-0000000018b1');
select public.save_push_subscription('https://push.example/b18', 'BPkey', 'authkey', 'Test UA');
select public.set_channel_muted(pg_temp.ch('general'), true);
select pg_temp.login('00000000-0000-4000-8000-0000000018c1');
select public.save_push_subscription('https://push.example/c18', 'BPkey', 'authkey', 'Test UA');
select pg_temp.login('00000000-0000-4000-8000-0000000018a1');
select public.send_message(pg_temp.ch('general'), 'Hey @Bob', null, '[]',
  array['00000000-0000-4000-8000-0000000018b1', '00000000-0000-4000-8000-0000000018e1', '00000000-0000-4000-8000-0000000018a1']::uuid[]);
select is((select mentions from public.chat_messages where body = 'Hey @Bob'),
  array['00000000-0000-4000-8000-0000000018b1']::uuid[], 'only people in the channel are kept as mentions');

reset role;
select is((select count(*)::int from public.notifications where category = 'mention'
            and user_id = '00000000-0000-4000-8000-0000000018b1' and title = 'Ann mentioned you in General'), 1,
  'the mentioned person is notified');
select is((select count(*)::int from public.notification_deliveries d join public.notifications n on n.id = d.notification_id
            where n.category = 'mention' and d.user_id = '00000000-0000-4000-8000-0000000018b1'), 1,
  'with a push, even though the channel is muted');
select is((select count(*)::int from public.notification_deliveries
            where chat_message_id is not null and user_id = '00000000-0000-4000-8000-0000000018b1'), 0,
  'and no second, ordinary chat push');
select is((select count(*)::int from public.notification_deliveries
            where chat_message_id is not null and user_id = '00000000-0000-4000-8000-0000000018c1'), 1,
  'others get the ordinary chat push');
select is((select count(*)::int from public.notifications where category = 'mention'
            and user_id in ('00000000-0000-4000-8000-0000000018a1', '00000000-0000-4000-8000-0000000018e1')), 0,
  'nobody else gets a mention notification');

-- Mark as unread
select pg_temp.login('00000000-0000-4000-8000-0000000018c1');
select public.mark_channel_read(pg_temp.ch('general'));
select is(pg_temp.unread('general'), 0, 'read channels have nothing unread');
select public.mark_channel_unread(pg_temp.ch('general'));
select is(pg_temp.unread('general'), 1, 'marking unread shows it unread');
select pg_temp.login('00000000-0000-4000-8000-0000000018a1');
select is((select count(*)::int from public.chat_read_states
            where user_id = '00000000-0000-4000-8000-0000000018c1' and last_read_at > now() - interval '1 minute'), 1,
  'others still see that you read it');
select throws_ok($$ select marked_unread from public.chat_read_states $$, '42501', null, 'the mark itself is private');
select pg_temp.login('00000000-0000-4000-8000-0000000018c1');
select public.mark_channel_read(pg_temp.ch('general'));
select is(pg_temp.unread('general'), 0, 'opening the channel clears it');
select public.mark_channel_unread(pg_temp.ch('general'));
select public.send_message(pg_temp.ch('general'), 'Me again');
select is(pg_temp.unread('general'), 0, 'posting clears it too');
select pg_temp.login('00000000-0000-4000-8000-0000000018e1');
select throws_ok($$ select public.mark_channel_unread(pg_temp.ch('general')) $$, '42501', null, 'other clubs can''t touch the channel');

select * from finish();
rollback;
