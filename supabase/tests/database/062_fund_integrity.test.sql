-- A retry must identify the original operation, including after review or deletion.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select plan(57);

create function pg_temp.ident(suffix text) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-0000000062' || suffix)::uuid
$$;
create function pg_temp.login(suffix text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', pg_temp.ident(suffix),
                                                            'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.file(filename text) returns text language sql as $$
  select pg_temp.ident('c1')::text || '/' || filename || '.jpg'
$$;
create function pg_temp.report(key text) returns uuid language sql as $$
  select public.report_fund_payment(pg_temp.ident('c1'), 175, '2026-08-03', 'bank', pg_temp.ident(key))
$$;
create function pg_temp.expense(filename text, key text) returns uuid language sql as $$
  select public.add_fund_entry(pg_temp.ident('c1'), 'expense', null, 280, null, 'Tea',
                               pg_temp.file(filename), pg_temp.ident(key))
$$;
create temp table ids (name text primary key, id uuid);
grant all on pg_temp.ids to authenticated;
create function pg_temp.id(p_name text) returns uuid language sql as $$
  select id from pg_temp.ids where name = p_name
$$;

insert into auth.users (id, email)
  select pg_temp.ident(x), x || '@fund-integrity.test' from unnest(array['a1','a2','b1']) x;
insert into public.clubs (id, name) values (pg_temp.ident('c1'), 'Fund A'), (pg_temp.ident('c2'), 'Fund B');
insert into public.club_members (club_id, user_id, role, status) values
  (pg_temp.ident('c1'), pg_temp.ident('a1'), 'admin', 'active'),
  (pg_temp.ident('c1'), pg_temp.ident('a2'), 'admin', 'active'),
  (pg_temp.ident('c1'), pg_temp.ident('b1'), 'member', 'active'),
  (pg_temp.ident('c2'), pg_temp.ident('a1'), 'admin', 'active');

select pg_temp.login('a1');
select throws_ok($$ select * from fund_private.requests $$, '42501', null, 'request receipts are private');
select throws_ok($$ select fund_private.report_fund_payment(pg_temp.ident('c1'), 12, null, '') $$,
  '42501', null, 'the old unguarded function is inaccessible');
select throws_ok($$ select public.report_fund_payment(pg_temp.ident('c1'), 12, null, '') $$,
  'P0001', 'Update the app before saving a fund entry', 'legacy reports fail closed');
select throws_ok($$ select public.add_fund_entry(pg_temp.ident('c1'), 'expense', null, 12, null, 'Tea', null) $$,
  'P0001', 'Update the app before saving a fund entry', 'legacy expense creation fails closed');
select is(public.fund_snapshot(pg_temp.ident('c1'), current_date),
  '{"paid_in_cents":0,"spent_cents":0,"pending_cents":0,"month_entries":[]}'::jsonb,
  'an empty ledger has zero totals');
select throws_ok($$ select public.fund_snapshot(pg_temp.ident('c3'), current_date) $$,
  '42501', null, 'unknown clubs give no snapshot');

-- Versioned settings across two admins, including two updates in this transaction.
select public.set_fund_settings(pg_temp.ident('c1'), 'lt12 1000 0111 0100 1000', ' Ann ', 1000, null);
create temp table original as select updated_at from public.fund_settings where club_id = pg_temp.ident('c1');
select lives_ok($$ select public.set_fund_settings(pg_temp.ident('c1'), 'LT121000011101001000', 'Ann', 1000, null) $$,
  'a retry after a lost creation acknowledgement compares normalized values');
select throws_ok($$ select public.set_fund_settings(pg_temp.ident('c1'), null, 'Unknown', 1000, null) $$,
  'P7502', null, 'a stale creation cannot replace an existing account');
select pg_temp.login('a2');
select public.set_fund_settings(pg_temp.ident('c1'), null, 'Bob', 1500, (select updated_at from original));
select ok((select updated_at > (select updated_at from original) from public.fund_settings
           where club_id = pg_temp.ident('c1')), 'a changed setting advances its version');
select pg_temp.login('a1');
select throws_ok($$ select public.set_fund_settings(pg_temp.ident('c1'), null, 'Ann', 1250,
                                                   (select updated_at from original)) $$,
  'P7502', null, 'a stale update cannot overwrite another admin');
select lives_ok($$ select public.set_fund_settings(pg_temp.ident('c1'), null, ' Bob ', 1500,
                                                  (select updated_at from original)) $$,
  'a matching retry after update succeeds despite the old version');

select pg_temp.login('b1');
insert into ids values ('first', pg_temp.report('01'));
select is(pg_temp.report('01'), pg_temp.id('first'), 'a replay returns the original payment ID');
select throws_ok($$ select public.report_fund_payment(pg_temp.ident('c1'), 175, '2026-08-03', 'edited',
                                                     pg_temp.ident('01')) $$,
  'P0001', 'Fund request already used for different details', 'a changed note cannot reuse the request');
select throws_ok($$ select public.fund_snapshot(pg_temp.ident('c2'), current_date) $$,
  '42501', null, 'a real club still requires membership');
reset role;
select is((select count(*) from public.notifications where dedupe_key = 'fund-report:' || pg_temp.id('first')),
  2::bigint, 'exactly one notification per admin');
update public.club_members set status = 'former' where user_id = pg_temp.ident('b1');
select pg_temp.login('b1');
select throws_ok($$ select public.delete_fund_entry(pg_temp.id('first')) $$,
  '42501', null, 'a removed author cannot withdraw a pending report');
select throws_ok($$ select pg_temp.report('01') $$, '42501', null, 'a removed author cannot replay either');
select throws_ok($$ select public.fund_snapshot(pg_temp.ident('c1'), current_date) $$,
  '42501', null, 'a removed author loses the snapshot');
select pg_temp.login('a1');
select throws_ok($$ select public.add_fund_entry(pg_temp.ident('c1'), 'contribution', pg_temp.ident('b1'),
  500, current_date, null, null, gen_random_uuid()) $$, 'P0001', 'Pick who paid',
  'a stale admin form cannot attribute a new payment to a removed member');
reset role;
update public.club_members set status = 'paused' where user_id = pg_temp.ident('b1');
select pg_temp.login('b1');
select lives_ok($$ select public.delete_fund_entry(pg_temp.id('first')) $$,
  'a paused member can withdraw their own pending payment');
select is(pg_temp.report('01'), pg_temp.id('first'), 'a delayed retry returns the withdrawn ID');
select is((select count(*) from public.fund_entries where club_id = pg_temp.ident('c1')), 0::bigint,
  'a withdrawn payment is never recreated');
insert into ids values ('confirmed', pg_temp.report('02')), ('pending', pg_temp.report('03'));
select pg_temp.login('a1');
select public.review_fund_entry(pg_temp.id('confirmed'), true);
select throws_ok($$ select public.review_fund_entry(pg_temp.id('confirmed'), false) $$,
  'P0001', 'This payment was already handled', 'a second review cannot change the result');
select pg_temp.login('b1');
select throws_ok($$ select public.delete_fund_entry(pg_temp.id('confirmed')) $$,
  '42501', null, 'a confirmed payment cannot be withdrawn');
select is(pg_temp.report('02'), pg_temp.id('confirmed'), 'a retry after confirmation keeps the same result');

-- Simulate actual Storage metadata, without sending any HTTP request.
reset role;
insert into storage.objects (bucket_id, name, owner_id, created_at) values
  ('fund-receipts', pg_temp.file('shared'), pg_temp.ident('a1')::text, now() - interval '2 days'),
  ('fund-receipts', pg_temp.file('other'), pg_temp.ident('a2')::text, now()),
  ('fund-receipts', pg_temp.file('abandoned'), pg_temp.ident('a1')::text, now() - interval '2 days'),
  ('fund-receipts', pg_temp.file('new'), pg_temp.ident('a1')::text, now());
select pg_temp.login('a1');
select is((select count(*) from storage.objects where bucket_id = 'fund-receipts'), 0::bigint,
  'even the admin cannot read unreferenced uploads');
select lives_ok($$ insert into storage.objects (bucket_id, name, owner_id)
  values ('fund-receipts', pg_temp.file('fresh'), pg_temp.ident('a1')::text) $$,
  'a current admin can upload at a fresh name');
select throws_ok($$ select pg_temp.expense('absent', '01') $$, 'P7503', 'Receipt expired. Upload it again.', 'missing file rejected with a definitive retry signal');
select throws_ok($$ select pg_temp.expense('other', '01') $$, 'P0001', 'Bad receipt', 'other uploader rejected');
insert into ids values ('tea', pg_temp.expense('shared', '01'));
select is(pg_temp.expense('shared', '01'), pg_temp.id('tea'),
  'request IDs are scoped to callers and a failed validation does not burn the ID');
select throws_ok($$ select pg_temp.report('01') $$, 'P0001', 'Fund request already used for different details',
  'request IDs cannot cross operations');
select throws_ok($$ select public.add_fund_entry(pg_temp.ident('c2'), 'expense', null, 280, null, 'Tea',
                                                pg_temp.file('shared'), pg_temp.ident('01')) $$,
  'P0001', 'Fund request already used for different details', 'request IDs cannot cross clubs');
insert into ids values ('second', pg_temp.expense('shared', '02'));
select pg_temp.login('b1');
select is((select count(*) from storage.objects where name = pg_temp.file('shared')), 1::bigint,
  'current members can read a referenced receipt');
select pg_temp.login('a1');
select is(public.delete_fund_entry(pg_temp.id('tea')), null::text, 'old clients get no Storage delete instruction');
reset role;
select public.run_cleanup();
select is((select array_agg(name order by name) from public.storage_cleanup where bucket = 'fund-receipts'),
  array[pg_temp.file('abandoned')], 'only old, unreferenced uploads are queued by the sweep');
-- A fresh failure stays bounded. A day-old exhausted queue starts a new
-- bounded cycle, retaining the permanent tombstone for delayed workers.
update public.storage_cleanup set attempts = 10 where name = pg_temp.file('abandoned');
select public.run_cleanup();
select is((select attempts from public.storage_cleanup where name = pg_temp.file('abandoned')), 10,
  'a recently exhausted worker is not immediately rearmed');
alter table public.storage_cleanup disable trigger storage_cleanup_updated_at;
update public.storage_cleanup set updated_at = now() - interval '2 days'
  where name = pg_temp.file('abandoned');
alter table public.storage_cleanup enable trigger storage_cleanup_updated_at;
insert into public.storage_cleanup (bucket, name, updated_at)
  values ('chat-photos', pg_temp.file('unrelated'), now() - interval '2 days');
select is(public.claim_storage_cleanup(
    (select decrypted_secret from vault.decrypted_secrets where name = 'push_dispatch_secret'), 1)->0->>'bucket',
  'chat-photos', 'only the unrelated, non-exhausted job is claimed');
alter table public.storage_cleanup disable trigger storage_cleanup_updated_at;
update public.storage_cleanup set updated_at = now() - interval '2 days'
  where name = pg_temp.file('unrelated');
alter table public.storage_cleanup enable trigger storage_cleanup_updated_at;
select public.complete_storage_cleanup(
  (select decrypted_secret from vault.decrypted_secrets where name = 'push_dispatch_secret'),
  '{}'::bigint[], 'chat-photos temporarily unavailable');
select is((select updated_at from public.storage_cleanup where name = pg_temp.file('abandoned')),
  now() - interval '2 days', 'an unrelated error annotation cannot postpone the fund retry clock');
select is((select updated_at from public.storage_cleanup where name = pg_temp.file('unrelated')),
  now(), 'other cleanup buckets retain their timestamp behavior');
select public.run_cleanup();
select is((select attempts from public.storage_cleanup where name = pg_temp.file('abandoned')), 0,
  'a prolonged Storage failure is retried in a later bounded cycle');
select ok(fund_private.receipt_retired(pg_temp.file('abandoned')),
  'rearming cleanup preserves the retired-path tombstone');
select pg_temp.login('a1');
select throws_ok($$ select pg_temp.expense('abandoned', '04') $$, 'P7503', 'Receipt expired. Upload it again.',
  'a queued file cannot be attached while deletion is in flight');
select is((select count(*) from storage.objects where name = pg_temp.file('shared')), 1::bigint,
  'removing one of two references preserves access');
select public.delete_fund_entry(pg_temp.id('second'));
select is((select count(*) from storage.objects where name = pg_temp.file('shared')), 0::bigint,
  'the last deletion immediately stops new reads before the worker runs');
select is(pg_temp.expense('shared', '02'), pg_temp.id('second'),
  'a late retry after deleting the receipt still returns the original result');
reset role;
select is((select count(*) from public.storage_cleanup where bucket = 'fund-receipts' and name = pg_temp.file('shared')),
  1::bigint, 'the last reference queues one durable cleanup');
select is((select count(*) from public.fund_entries where receipt_path = pg_temp.file('shared')),
  0::bigint, 'expense retries never resurrect deleted rows');

-- Model a late second worker. One worker has already acknowledged the queue
-- item. Metadata at that name must never be attached as new evidence.
delete from public.storage_cleanup where bucket = 'fund-receipts' and name = pg_temp.file('shared');
select pg_temp.login('a1');
select ok(not public.can_access_fund_receipt(pg_temp.file('shared'), true),
  'the upload policy denies a retired name even after worker acknowledgement');
select throws_ok($$ select pg_temp.expense('shared', '05') $$, 'P7503', 'Receipt expired. Upload it again.',
  'a fresh operation cannot reuse the old file while late deletes may still arrive');
select is(pg_temp.expense('shared', '01'), pg_temp.id('tea'),
  'a retired path still permits immutable request reconciliation');
reset role;

-- A large ledger exceeds both the history row cap and the int4 sum range.
insert into public.fund_entries (club_id, kind, amount_cents, status, period)
  select pg_temp.ident('c1'), 'contribution', 3000000, 'confirmed', '2026-12-01'
    from generate_series(1, 1001);
insert into public.fund_entries (club_id, kind, amount_cents, status) values
  (pg_temp.ident('c1'), 'expense', 245, 'confirmed'),
  (pg_temp.ident('c1'), 'contribution', 500, 'rejected'),
  (pg_temp.ident('c2'), 'expense', 999, 'confirmed');
select pg_temp.login('a1');
create temp table totals as select public.fund_snapshot(pg_temp.ident('c1'), '2026-12-20') as result;
select is((select result - 'month_entries' from totals),
  '{"paid_in_cents":3003000175,"spent_cents":245,"pending_cents":175}'::jsonb,
  'totals include all confirmed rows, excluding rejected entries and other clubs');
select is((select jsonb_array_length(result->'month_entries') from totals), 1002,
  'all 1001 month entries and an older pending report are returned');
select ok((select result->'month_entries' @> jsonb_build_array(jsonb_build_object('id', pg_temp.id('pending')))
           from totals), 'a pending payment outside the selected month is reviewable');

reset role;
select lives_ok($$ delete from auth.users where id = pg_temp.ident('b1') $$,
  'deleting an account with pending and confirmed contributions succeeds');
select ok((select status = 'rejected' and user_id is null and created_by is null
             from public.fund_entries where id = pg_temp.id('pending')), 'pending report is closed and anonymized');
select ok((select status = 'confirmed' and user_id is null and created_by is null
             from public.fund_entries where id = pg_temp.id('confirmed')), 'confirmed history remains intact');
select is((select count(*) from fund_private.requests where user_id = pg_temp.ident('b1')),
  0::bigint, 'account deletion also removes the private request receipts');

select * from finish();
rollback;
