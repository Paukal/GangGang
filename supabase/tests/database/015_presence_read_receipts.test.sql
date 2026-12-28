-- pgTAP: last seen, presence topic access, and read states visible to channel members only.
begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(12);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000015a1', 'a@seen.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000015b1', 'b@seen.test', '{"given_name":"Bob"}'),
  ('00000000-0000-4000-8000-0000000015c1', 'c@seen.test', '{"given_name":"Cid"}'),
  ('00000000-0000-4000-8000-0000000015e1', 'e@seen.test', '{"given_name":"Eve"}');
insert into public.clubs (id, name) values
  ('00000000-0000-4000-8000-0000000015f1', 'Seen Club'),
  ('00000000-0000-4000-8000-0000000015f9', 'Other Club');
insert into public.club_settings (club_id) values
  ('00000000-0000-4000-8000-0000000015f1'), ('00000000-0000-4000-8000-0000000015f9');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000015f1', '00000000-0000-4000-8000-0000000015a1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000015f1', '00000000-0000-4000-8000-0000000015b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000015f1', '00000000-0000-4000-8000-0000000015c1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000015f9', '00000000-0000-4000-8000-0000000015e1', 'admin', 'active');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.ch(p_slug text) returns uuid language sql security definer as $$
  select id from public.chat_channels where club_id = '00000000-0000-4000-8000-0000000015f1' and slug = p_slug
$$;
grant execute on function pg_temp.ch(text) to authenticated;

-- Last seen
select pg_temp.login('00000000-0000-4000-8000-0000000015a1');
select public.touch_last_seen();
select pg_temp.login('00000000-0000-4000-8000-0000000015b1');
select ok((select last_seen_at > now() - interval '1 minute' from public.profiles
           where id = '00000000-0000-4000-8000-0000000015a1'), 'fellow members see when you were last active');
select pg_temp.login('00000000-0000-4000-8000-0000000015e1');
select is((select count(*)::int from public.profiles where id = '00000000-0000-4000-8000-0000000015a1'), 0,
  'other clubs don''t');

-- Presence topic
select pg_temp.login('00000000-0000-4000-8000-0000000015a1');
select ok(public.can_use_presence_topic('presence:00000000-0000-4000-8000-0000000015f1'), 'members join their club''s presence');
select ok(not public.can_use_presence_topic('presence:00000000-0000-4000-8000-0000000015f9'), 'not another club''s');
select ok(not public.can_use_presence_topic('presence:nonsense'), 'nor made-up topics');

-- Read states: A reads General; B sees it, Eve doesn't.
select public.mark_channel_read(pg_temp.ch('general'));
select pg_temp.login('00000000-0000-4000-8000-0000000015b1');
select is((select count(*)::int from public.chat_read_states
           where channel_id = pg_temp.ch('general') and user_id = '00000000-0000-4000-8000-0000000015a1'), 1,
  'channel members see when others read it');
select throws_ok($$ insert into public.chat_read_states (channel_id, user_id, last_read_at)
                    values (pg_temp.ch('general'), '00000000-0000-4000-8000-0000000015a1', now()) $$,
  '42501', null, 'but cannot write them');
select pg_temp.login('00000000-0000-4000-8000-0000000015e1');
select is((select count(*)::int from public.chat_read_states where user_id = '00000000-0000-4000-8000-0000000015a1'), 0,
  'other clubs see nothing');

-- Private channel: A and B only; C can't see their read states.
select pg_temp.login('00000000-0000-4000-8000-0000000015a1');
select public.create_channel('00000000-0000-4000-8000-0000000015f1', 'Duo', '', array['00000000-0000-4000-8000-0000000015b1']::uuid[]);
select public.mark_channel_read(pg_temp.ch('duo'));
select pg_temp.login('00000000-0000-4000-8000-0000000015b1');
select is((select count(*)::int from public.chat_read_states where channel_id = pg_temp.ch('duo')), 1,
  'private channel members see read states');
select pg_temp.login('00000000-0000-4000-8000-0000000015c1');
select is((select count(*)::int from public.chat_read_states where channel_id = pg_temp.ch('duo')), 0,
  'people outside the private channel don''t');

-- Chat list: who has seen the last message (A read General; C wrote the message).
reset role;
insert into public.chat_messages (channel_id, club_id, sender_id, kind, body, created_at)
values (pg_temp.ch('general'), '00000000-0000-4000-8000-0000000015f1', '00000000-0000-4000-8000-0000000015c1',
        'user', 'Hello all', now() - interval '1 minute');
select pg_temp.login('00000000-0000-4000-8000-0000000015b1');
select is((select x -> 'last_message' -> 'seen_by'
             from jsonb_array_elements(public.chat_overview('00000000-0000-4000-8000-0000000015f1')) x
            where x ->> 'slug' = 'general'),
  '["00000000-0000-4000-8000-0000000015a1"]'::jsonb, 'the chat list shows who has seen the last message');
select pg_temp.login('00000000-0000-4000-8000-0000000015c1');
select ok((select x -> 'last_message' -> 'seen_by'
             from jsonb_array_elements(public.chat_overview('00000000-0000-4000-8000-0000000015f1')) x
            where x ->> 'slug' = 'general') = '["00000000-0000-4000-8000-0000000015a1"]'::jsonb,
  'the author sees the same readers (never themselves)');

select * from finish();
rollback;
