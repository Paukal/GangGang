-- pgTAP: titles (badges that move between members), worked out from the last 30 days.
begin;
-- Recreate 8.7 history only inside this rolled-back fixture. See 066 for sealed posts.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(12);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000055a1', 'a@titles.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000055b1', 'b@titles.test', '{"given_name":"Bob"}'),
  ('00000000-0000-4000-8000-0000000055c1', 'c@titles.test', '{"given_name":"Cat"}');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-0000000055f1', 'Titles Club');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-0000000055f1');
insert into public.club_members (club_id, user_id, role, status, created_at) values
  ('00000000-0000-4000-8000-0000000055f1', '00000000-0000-4000-8000-0000000055a1', 'admin', 'active', now() - interval '3 days'),
  ('00000000-0000-4000-8000-0000000055f1', '00000000-0000-4000-8000-0000000055b1', 'member', 'active', now() - interval '2 days'),
  ('00000000-0000-4000-8000-0000000055f1', '00000000-0000-4000-8000-0000000055c1', 'member', 'active', now() - interval '1 day');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.general() returns uuid language sql as $$
  select id from public.chat_channels where club_id = '00000000-0000-4000-8000-0000000055f1' and slug = 'general'
$$;
-- n messages from a user at 02:00 Vilnius time, spread over the last days.
create function pg_temp.night(p_user uuid, n int, p_channel uuid default null) returns void language sql as $$
  insert into public.chat_messages (channel_id, club_id, sender_id, body, created_at)
  select coalesce(p_channel, pg_temp.general()), '00000000-0000-4000-8000-0000000055f1', p_user, 'late ' || i,
         ((date_trunc('day', now() at time zone 'Europe/Vilnius') - make_interval(days => 1 + i % 5)
           + interval '2 hours' + make_interval(mins => i)) at time zone 'Europe/Vilnius')
    from generate_series(1, n) i
$$;
create function pg_temp.holder(p_title text) returns uuid language sql as $$
  select user_id from public.member_titles where club_id = '00000000-0000-4000-8000-0000000055f1' and title = p_title
$$;
grant execute on function pg_temp.holder(text) to authenticated;

-- Ann: 12 late messages, Bob: 9 (below the minimum of 10).
select pg_temp.night('00000000-0000-4000-8000-0000000055a1', 12);
select pg_temp.night('00000000-0000-4000-8000-0000000055b1', 9);
select public.refresh_member_titles('00000000-0000-4000-8000-0000000055f1');
select is(pg_temp.holder('night_owl'), '00000000-0000-4000-8000-0000000055a1'::uuid, 'Ann is the Night Owl');
select is((select detail from public.member_titles where club_id = '00000000-0000-4000-8000-0000000055f1'
            and title = 'night_owl'), '12 messages between midnight and 5:00', 'with the reason');
select is((select count(*)::int from public.club_activity where club_id = '00000000-0000-4000-8000-0000000055f1'
            and kind = 'title' and actor_id = '00000000-0000-4000-8000-0000000055a1'
            and detail = 'Night Owl' and target_id is null), 1, 'Latest activity: she took the title');

-- Bob ties at 12: the holder keeps it.
select pg_temp.night('00000000-0000-4000-8000-0000000055b1', 3);
select public.refresh_member_titles('00000000-0000-4000-8000-0000000055f1');
select is(pg_temp.holder('night_owl'), '00000000-0000-4000-8000-0000000055a1'::uuid, 'a tie keeps the holder');

-- Bob pulls ahead: he takes it from Ann.
select pg_temp.night('00000000-0000-4000-8000-0000000055b1', 2);
select public.refresh_member_titles('00000000-0000-4000-8000-0000000055f1');
select is(pg_temp.holder('night_owl'), '00000000-0000-4000-8000-0000000055b1'::uuid, 'more late messages: Bob takes it');
select is((select count(*)::int from public.club_activity where club_id = '00000000-0000-4000-8000-0000000055f1'
            and kind = 'title' and actor_id = '00000000-0000-4000-8000-0000000055b1'
            and target_id = '00000000-0000-4000-8000-0000000055a1'), 1, '"took Night Owl from Ann"');
select is(public.refresh_member_titles('00000000-0000-4000-8000-0000000055f1'), 0, 'nothing changed: no new lines');

-- Private chats don't count.
insert into public.chat_channels (id, club_id, slug, name, kind, direct_key) values
  ('00000000-0000-4000-8000-0000000055d1', '00000000-0000-4000-8000-0000000055f1', 'dm-test', 'DM', 'direct', 'test-key');
select pg_temp.night('00000000-0000-4000-8000-0000000055c1', 20, '00000000-0000-4000-8000-0000000055d1');
select public.refresh_member_titles('00000000-0000-4000-8000-0000000055f1');
select is(pg_temp.holder('night_owl'), '00000000-0000-4000-8000-0000000055b1'::uuid, 'private chat messages don''t count');

-- Only the last 30 days count: old messages make the title go away.
update public.chat_messages set created_at = created_at - interval '40 days'
 where club_id = '00000000-0000-4000-8000-0000000055f1';
select public.refresh_member_titles('00000000-0000-4000-8000-0000000055f1');
select is(pg_temp.holder('night_owl'), null, 'nobody qualifies: no Night Owl');

-- Members read titles; nobody can run the job or write titles.
select pg_temp.login('00000000-0000-4000-8000-0000000055c1');
select lives_ok($$ select count(*) from public.member_titles $$, 'members can read titles');
select throws_ok($$ select public.refresh_member_titles('00000000-0000-4000-8000-0000000055f1') $$,
  '42501', null, 'members can''t run the title job');
select throws_ok($$ insert into public.member_titles (club_id, title, user_id, emoji, name, detail, value)
                    values ('00000000-0000-4000-8000-0000000055f1', 'x', '00000000-0000-4000-8000-0000000055c1',
                            '🏅', 'Me', 'me', 1) $$,
  '42501', null, 'or give themselves a title');

select finish();
rollback;
