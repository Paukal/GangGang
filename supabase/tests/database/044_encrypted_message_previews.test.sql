-- pgTAP: encrypted text is stored as supplied and summarized without exposing the envelope.
begin;
-- Recreate pre-upgrade history only in this rolled-back legacy fixture.
alter table public.chat_channels drop constraint chat_channels_require_encryption,
  alter column sealed_only set default false;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(9);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000041a1', 'a@encrypted-preview.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000041b1', 'b@encrypted-preview.test', '{"given_name":"Bob"}');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-0000000041f1', 'Encrypted Preview Club');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-0000000041f1');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000041f1', '00000000-0000-4000-8000-0000000041a1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000041f1', '00000000-0000-4000-8000-0000000041b1', 'member', 'active');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;

create function pg_temp.channel_id(p_slug text) returns uuid language sql as $$
  select c.id from public.chat_channels c
   where c.club_id = '00000000-0000-4000-8000-0000000041f1'
     and c.slug = p_slug
$$;

create function pg_temp.overview_body(p_slug text) returns text language sql as $$
  select c -> 'last_message' ->> 'body'
    from jsonb_array_elements(public.chat_overview('00000000-0000-4000-8000-0000000041f1')) c
   where c ->> 'slug' = p_slug
$$;

-- A different chat for each message keeps each preview deterministic within this transaction.
insert into public.chat_channels (club_id, slug, name, kind, position)
values ('00000000-0000-4000-8000-0000000041f1', 'extra', 'Extra', 'public', 60);
select pg_temp.login('00000000-0000-4000-8000-0000000041b1');
select public.save_push_subscription('https://push.example/b41', 'BPkey', 'authkey', 'Test UA');
select pg_temp.login('00000000-0000-4000-8000-0000000041a1');
select public.send_message(pg_temp.channel_id('general'), 'ggenc1.test-header..abcdefghijklmnop.test-body.abcdefghijklmnopqrstuv');
select public.send_message(pg_temp.channel_id('weekly'), 'ggenc1. is ordinary text');
select public.send_message(pg_temp.channel_id('extra'), 'timed text', p_expires_in => 60);

select pg_temp.login('00000000-0000-4000-8000-0000000041b1');
select is((select body from public.chat_messages where channel_id = pg_temp.channel_id('general')),
  'ggenc1.test-header..abcdefghijklmnop.test-body.abcdefghijklmnopqrstuv', 'the recipient can retrieve the original envelope');
select is(pg_temp.overview_body('general'), 'Encrypted text', 'the chat overview hides the envelope');
select is(pg_temp.overview_body('weekly'), 'ggenc1. is ordinary text', 'the chat overview keeps ordinary text');
select is(pg_temp.overview_body('extra'), '⏱ Self-destructing message', 'the chat overview hides timed text');

select is((select array_agg(body) from public.search_messages('00000000-0000-4000-8000-0000000041f1', 'ggenc1')),
  array['ggenc1. is ordinary text'], 'search excludes encrypted text and keeps ordinary hits');

reset role;
select is((select body from public.notification_deliveries
           where user_id = '00000000-0000-4000-8000-0000000041b1' and url = '/chat/general'),
  'Encrypted text', 'the push hides the envelope');
select is((select body from public.notification_deliveries
           where user_id = '00000000-0000-4000-8000-0000000041b1' and url = '/chat/weekly'),
  'ggenc1. is ordinary text', 'the push keeps ordinary text');
select is((select body from public.notification_deliveries
           where user_id = '00000000-0000-4000-8000-0000000041b1' and url = '/chat/extra'),
  '⏱ Self-destructing message', 'the push still hides timed text');
select ok(not has_function_privilege('authenticated', 'public.message_preview(public.chat_messages)', 'EXECUTE'),
  'the preview helper remains private to the server');

select * from finish();
rollback;
