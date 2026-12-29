-- pgTAP: club fund ledger. Members report payments; admins confirm, add expenses and settings.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(24);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000052a1', 'a@fund.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000052b1', 'b@fund.test', '{"given_name":"Bob"}'),
  ('00000000-0000-4000-8000-0000000052c1', 'c@other.test', '{"given_name":"Cid"}');
insert into public.clubs (id, name) values
  ('00000000-0000-4000-8000-0000000052f1', 'Fund'), ('00000000-0000-4000-8000-0000000052f2', 'Other');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000052f1', '00000000-0000-4000-8000-0000000052a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000052f1', '00000000-0000-4000-8000-0000000052b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000052f2', '00000000-0000-4000-8000-0000000052c1', 'member', 'active');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;

-- Settings: admins only, IBAN checked.
select pg_temp.login('00000000-0000-4000-8000-0000000052b1');
select throws_ok($$ select public.set_fund_settings('00000000-0000-4000-8000-0000000052f1', null, null, 1000) $$,
  '42501', null, 'members can''t change the fund settings');
select pg_temp.login('00000000-0000-4000-8000-0000000052a1');
select throws_ok($$ select public.set_fund_settings('00000000-0000-4000-8000-0000000052f1', 'LT12 1000 0111 0100 1001', 'Ann', 1000) $$,
  'P0001', null, 'a wrong IBAN is refused');
select lives_ok($$ select public.set_fund_settings('00000000-0000-4000-8000-0000000052f1', 'lt12 1000 0111 0100 1000', ' Ann A ', 1000) $$,
  'admin saves the settings');
select is((select iban || '|' || recipient || '|' || monthly_cents from public.fund_settings
            where club_id = '00000000-0000-4000-8000-0000000052f1'),
  'LT121000011101001000|Ann A|1000', 'IBAN is tidied, name trimmed');
select throws_ok($$ select public.set_fund_pay_link('00000000-0000-4000-8000-0000000052f1', 'swedbank.lt/pay') $$,
  'P0001', 'Paste the whole payment link (it starts with https://)', 'the pay link must be a full https link');
select lives_ok($$ select public.set_fund_pay_link('00000000-0000-4000-8000-0000000052f1', ' https://www.swedbank.lt/r/abc123 ') $$,
  'admin saves a payment link');
select is((select pay_link || '|' || iban from public.fund_settings where club_id = '00000000-0000-4000-8000-0000000052f1'),
  'https://www.swedbank.lt/r/abc123|LT121000011101001000', 'trimmed, and the other settings stay');
select pg_temp.login('00000000-0000-4000-8000-0000000052b1');
select throws_ok($$ select public.set_fund_pay_link('00000000-0000-4000-8000-0000000052f1', null) $$,
  '42501', 'Only admins can change the fund settings', 'members can''t change it');
select is((select pay_link from public.fund_settings where club_id = '00000000-0000-4000-8000-0000000052f1'),
  'https://www.swedbank.lt/r/abc123', 'members can read it');
select throws_ok($$ select public.set_fund_rules('00000000-0000-4000-8000-0000000052f1', 'No.') $$,
  '42501', 'Only admins can change the fund settings', 'members can''t change the rules');
select pg_temp.login('00000000-0000-4000-8000-0000000052a1');
select lives_ok($$ select public.set_fund_rules('00000000-0000-4000-8000-0000000052f1', E'  Rule one.\nRule two.  ') $$,
  'admin writes the rules');
select is((select rules from public.fund_settings where club_id = '00000000-0000-4000-8000-0000000052f1'),
  E'Rule one.\nRule two.', 'saved trimmed');
select pg_temp.login('00000000-0000-4000-8000-0000000052b1');

-- Bob reports a payment: pending, admin told.
select pg_temp.login('00000000-0000-4000-8000-0000000052b1');
create temp table e as select public.report_fund_payment('00000000-0000-4000-8000-0000000052f1', 1000, '2026-12-17', null) as id;
grant select on e to authenticated;
select is((select status || '|' || period from public.fund_entries where id = (select id from e)),
  'pending|2026-12-01', 'a reported payment waits for confirmation, for its month');
select throws_ok($$ insert into public.fund_entries (club_id, kind, user_id, amount_cents, status)
  values ('00000000-0000-4000-8000-0000000052f1', 'contribution', '00000000-0000-4000-8000-0000000052b1', 5, 'confirmed') $$,
  '42501', null, 'members can''t write the ledger directly');
select throws_ok(format('select public.review_fund_entry(%L, true)', (select id from e)), '42501', null,
  'members can''t confirm payments');
reset role;
select is((select title from public.notifications where dedupe_key = 'fund-report:' || (select id from e)),
  '💶 Bob paid €10 to the fund', 'the admin hears about it');

-- Admin confirms; Bob hears.
select pg_temp.login('00000000-0000-4000-8000-0000000052a1');
select public.review_fund_entry((select id from e), true);
reset role;
select is((select status from public.fund_entries where id = (select id from e)), 'confirmed', 'admin confirms it');
select is((select title from public.notifications where dedupe_key = 'fund-review:' || (select id from e)),
  '✅ Your €10 payment is confirmed', 'the member hears it''s confirmed');

-- Expenses need a note; receipts must be in the club's folder.
select pg_temp.login('00000000-0000-4000-8000-0000000052a1');
select throws_ok($$ select public.add_fund_entry('00000000-0000-4000-8000-0000000052f1', 'expense', null, 450, null, '', null) $$,
  'P0001', null, 'an expense says what it was for');
select throws_ok($$ select public.add_fund_entry('00000000-0000-4000-8000-0000000052f1', 'expense', null, 450, null, 'Beer',
  '00000000-0000-4000-8000-0000000052f2/x.jpg') $$, 'P0001', null, 'receipts stay in the club''s folder');
select lives_ok($$ select public.add_fund_entry('00000000-0000-4000-8000-0000000052f1', 'expense', null, 450, null, 'Beer',
  '00000000-0000-4000-8000-0000000052f1/r.jpg') $$, 'admin records an expense');

-- Bob takes back a pending report, but not a confirmed one.
select pg_temp.login('00000000-0000-4000-8000-0000000052b1');
create temp table e2 as select public.report_fund_payment('00000000-0000-4000-8000-0000000052f1', 500, current_date, 'cash?') as id;
select throws_ok(format('select public.delete_fund_entry(%L)', (select id from e)), '42501', null,
  'confirmed entries stay');
select public.delete_fund_entry((select id from e2));
select is((select count(*)::int from public.fund_entries where club_id = '00000000-0000-4000-8000-0000000052f1'), 2,
  'a pending report can be taken back');

-- Other clubs see nothing.
select pg_temp.login('00000000-0000-4000-8000-0000000052c1');
select is((select count(*)::int from public.fund_entries) + (select count(*)::int from public.fund_settings), 0,
  'other clubs don''t see the fund');

select * from finish();
rollback;
