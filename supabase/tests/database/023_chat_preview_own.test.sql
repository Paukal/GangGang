-- pgTAP: chat list previews know who wrote the last message ("You: …") and whether a
-- private chat's last reaction is on the reactor's own message.
begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(4);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000023a1', 'a@prev.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000023b1', 'b@prev.test', '{"given_name":"Bob"}');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-0000000023f1', 'Prev Club');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-0000000023f1');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000023f1', '00000000-0000-4000-8000-0000000023a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000023f1', '00000000-0000-4000-8000-0000000023b1', 'member', 'active');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create table pg_temp.ids (k text primary key, v uuid);
grant all on pg_temp.ids to authenticated;
create function pg_temp.direct() returns jsonb language sql as $$
  select x from jsonb_array_elements(public.chat_overview('00000000-0000-4000-8000-0000000023f1')) x
   where x ->> 'kind' = 'direct'
$$;

-- Ann writes Bob privately, then reacts to her own message.
select pg_temp.login('00000000-0000-4000-8000-0000000023a1');
insert into pg_temp.ids values ('dm', (public.open_direct_chat('00000000-0000-4000-8000-0000000023f1',
                                                                 '00000000-0000-4000-8000-0000000023b1')).id);
insert into pg_temp.ids values ('m', (select (public.send_message((select v from pg_temp.ids where k = 'dm'), 'hi')).id));
select is(pg_temp.direct() -> 'last_message' ->> 'sender_id', '00000000-0000-4000-8000-0000000023a1',
  'the last message says who wrote it');
select public.set_reaction((select v from pg_temp.ids where k = 'm'), '😂');
select is((pg_temp.direct() -> 'last_reaction' ->> 'own_message')::boolean, true,
  'a reaction on your own message is marked as such');

-- Bob sees the same reaction as Ann's on her own message, not on his.
select pg_temp.login('00000000-0000-4000-8000-0000000023b1');
select is((pg_temp.direct() -> 'last_reaction' ->> 'own_message')::boolean, true,
  'the other person sees it was on the reactor''s own message');
select is((pg_temp.direct() -> 'last_reaction' ->> 'on_mine')::boolean, false,
  'and not on theirs');

select * from finish();
rollback;
