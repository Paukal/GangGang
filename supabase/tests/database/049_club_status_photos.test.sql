-- Statuses are club-wide and cannot write plaintext into encrypted rooms.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select plan(28);

create function pg_temp.ident(suffix text) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-0000000044' || suffix)::uuid
$$;
create function pg_temp.login(suffix text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', pg_temp.ident(suffix), 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.photo(member text, filename text) returns jsonb language sql immutable as $$
  select jsonb_build_object('path', pg_temp.ident('f1') || '/' || pg_temp.ident(member) || '/' ||
                                   pg_temp.ident(filename) || '.webp', 'w', 400, 'h', 300)
$$;
create function pg_temp.path(filename text) returns text language sql immutable as $$
  select pg_temp.photo('a1', filename)->>'path'
$$;

insert into auth.users (id, email, raw_user_meta_data) values
  (pg_temp.ident('a1'), 'a@status.test', '{"given_name":"Ann"}'),
  (pg_temp.ident('b1'), 'b@status.test', '{"given_name":"Bob"}'),
  (pg_temp.ident('e1'), 'e@status.test', '{"given_name":"Eve"}');
insert into public.clubs (id, name) values (pg_temp.ident('f1'), 'Status Club');
insert into public.club_settings (club_id) values (pg_temp.ident('f1'));
insert into public.club_members (club_id, user_id, role, status) values
  (pg_temp.ident('f1'), pg_temp.ident('a1'), 'member', 'active'),
  (pg_temp.ident('f1'), pg_temp.ident('b1'), 'member', 'active');

select pg_temp.login('b1');
select is((public.start_out(pg_temp.ident('f1'), 'free', 'before', 60, p_mirror => false)).chat_message_id,
          null::uuid, 'the new client never mirrors, even before the lock');
reset role;
update public.chat_channels set sealed_only = true where club_id = pg_temp.ident('f1') and slug = 'weekly';

select pg_temp.login('e1');
select throws_ok($$ insert into storage.objects (bucket_id, name) values
    ('out-photos', pg_temp.photo('e1','01')->>'path') $$, '42501', null, 'non-members cannot upload');
select pg_temp.login('a1');
select throws_ok($$ insert into storage.objects (bucket_id, name) values
    ('out-photos', pg_temp.photo('b1','01')->>'path') $$, '42501', null, 'cannot use another member’s folder');
select throws_ok($$ insert into storage.objects (bucket_id, name) values
    ('out-photos', pg_temp.path('01') || '.bin') $$, '42501', null, 'reject unrelated file types');
insert into storage.objects (bucket_id, name, owner_id) values
  ('out-photos', pg_temp.path('01'), pg_temp.ident('a1')::text),
  ('out-photos', pg_temp.path('02'), pg_temp.ident('a1')::text);
select is((select count(*) from storage.objects where name = pg_temp.path('01')), 0::bigint,
          'unattached status photos are private');
select throws_ok($$ select public.start_out(pg_temp.ident('f1'), 'out', 'invalid', 120,
    pg_temp.photo('a1','03'), p_mirror => false) $$, '22023', null, 'missing object is refused');
select throws_ok($$ select public.start_out(pg_temp.ident('f1'), 'out', 'invalid', 120,
    pg_temp.photo('a1','01')) $$, 'P0001', null, 'legacy chat photo path is unavailable in locked Meet');

select lives_ok($$ select public.start_out(pg_temp.ident('f1'), 'out', 'party', 120,
    pg_temp.photo('a1','01'), 20::smallint, 75::smallint, p_mirror => false) $$,
    'post a photo and hype meter with Meet locked');
select is((select photo->>'bucket' from public.out_statuses where note = 'party'), 'out-photos',
          'photo uses the separate private bucket');
select is((select hype from public.out_statuses where note = 'party'), 75::smallint,
          'the status photo and hype are stored together');
select public.set_out_hype((select id from public.out_statuses where note = 'party'), 90::smallint);
select is((select hype from public.out_statuses where note = 'party' and photo->>'path' = pg_temp.path('01')),
          90::smallint, 'updating hype preserves the status photo');
select pg_temp.login('b1');
select is((select count(*) from storage.objects where name = pg_temp.path('01')), 1::bigint,
          'fellow members can read status photo');
select is((select count(*) from public.notifications where category = 'spontaneous'
            and title like '%party%'), 1::bigint, 'club notification still sent');
select throws_ok($$ select public.start_out(pg_temp.ident('f1'), 'free', 'invalid', 120,
    pg_temp.photo('a1','01'), p_mirror => false) $$, '22023', null, 'cannot claim someone else’s photo');
select pg_temp.login('e1');
select is((select count(*) from storage.objects where name = pg_temp.path('01')), 0::bigint,
          'other clubs cannot read a status photo');
select pg_temp.login('a1');
select public.end_out((select id from public.out_statuses where note = 'party'));
select is((select count(*) from storage.objects where name = pg_temp.path('01')), 0::bigint,
          'ending removes photo access immediately');
select public.reopen_out((select id from public.out_statuses where note = 'party'));
select is((select count(*) from storage.objects where name = pg_temp.path('01')), 1::bigint,
          'Undo restores access');

reset role;
update storage.objects set created_at = now() - interval '2 days'
  where bucket_id = 'out-photos' and name in (pg_temp.path('01'), pg_temp.path('02'));
select public.run_cleanup();
select is((select count(*) from public.storage_cleanup where bucket = 'out-photos' and name = pg_temp.path('02')),
          1::bigint, 'old unused upload is queued for cleanup');
select is((select count(*) from public.storage_cleanup where bucket = 'out-photos' and name = pg_temp.path('01')),
          0::bigint, 'active status keeps its photo');
update public.out_statuses set until = now() - interval '1 minute' where note = 'party';
select public.run_cleanup();
select is((select count(*) from public.storage_cleanup where bucket = 'out-photos' and name = pg_temp.path('01')),
          1::bigint, 'expired status photo is queued for cleanup');

select pg_temp.login('a1');
select lives_ok($$ select public.start_out(pg_temp.ident('f1'), 'free', 'locked Meet', 60) $$,
                'legacy status text works after Meet locks');
reset role;
update public.chat_channels set is_archived = (slug = 'weekly'), sealed_only = true
 where club_id = pg_temp.ident('f1') and slug in ('weekly', 'general');
select pg_temp.login('a1');
select lives_ok($$ select public.start_out(pg_temp.ident('f1'), 'out', 'locked General', 60) $$,
                'legacy status text works with locked General fallback');
reset role;
select is((select count(*) from public.chat_messages where club_id = pg_temp.ident('f1') and kind = 'user'),
          0::bigint, 'no status here wrote to chat, including the unlocked fallback');
select pg_temp.login('a1');
select public.end_out((select id from public.out_statuses where note='locked General'));
select public.start_out(pg_temp.ident('f1'),'free','replacement',60,p_mirror => false);
select throws_ok($$ select public.reopen_out((select id from public.out_statuses where note='locked General')) $$,
  'P0001',null,'stale undo cannot restore replaced status');
select is((select count(*) from public.out_statuses where user_id=auth.uid() and ended_at is null),
  1::bigint,'only one status remains open');
select set_config('test.replacement',(select id from public.out_statuses where note='replacement')::text,true);
select public.end_out(current_setting('test.replacement')::uuid);
select throws_ok($$ select public.reopen_out((select id from public.out_statuses where note='locked General')) $$,
  'P0001',null,'ending its replacement does not make an older status eligible');
select lives_ok($$ select public.reopen_out(current_setting('test.replacement')::uuid) $$,'latest explicit end is reversible');
select public.end_out(current_setting('test.replacement')::uuid);
reset role;
update public.club_members set status='former' where user_id=pg_temp.ident('a1');
select pg_temp.login('a1');
select throws_ok($$ select public.reopen_out(current_setting('test.replacement')::uuid) $$,
  'P0001',null,'former member cannot restore a status');
select * from finish();
rollback;
