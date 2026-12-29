-- pgTAP: the admin-only fund member list (starter's fee, paid in, correction, link-opened hint).
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(13);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000058a1', 'a@fm.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000058b1', 'b@fm.test', '{"given_name":"Bob"}'),
  ('00000000-0000-4000-8000-0000000058c1', 'c@fm.test', '{"given_name":"Cat"}'),
  ('00000000-0000-4000-8000-0000000058d1', 'd@fm.test', '{"given_name":"Dan"}');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-0000000058f1', 'Fund list');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000058f1', '00000000-0000-4000-8000-0000000058a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000058f1', '00000000-0000-4000-8000-0000000058b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000058f1', '00000000-0000-4000-8000-0000000058c1', 'member', 'paused');
-- Dan isn't in the club. Bob paid €10 + €5 (confirmed) and reported €7 (pending); a €20 expense.
insert into public.fund_entries (club_id, kind, user_id, amount_cents, status, note) values
  ('00000000-0000-4000-8000-0000000058f1', 'contribution', '00000000-0000-4000-8000-0000000058b1', 1000, 'confirmed', null),
  ('00000000-0000-4000-8000-0000000058f1', 'contribution', '00000000-0000-4000-8000-0000000058b1', 500, 'confirmed', null),
  ('00000000-0000-4000-8000-0000000058f1', 'contribution', '00000000-0000-4000-8000-0000000058b1', 700, 'pending', null),
  ('00000000-0000-4000-8000-0000000058f1', 'expense', null, 2000, 'confirmed', 'Beer');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.row_of(p_user uuid) returns text language sql as $$
  select concat_ws('|', coalesce(starter_fee_cents::text, '-'), paid_cents, adjustment_cents, link_opened_at is not null)
    from public.fund_member_summary('00000000-0000-4000-8000-0000000058f1') where user_id = p_user;
$$;

-- ------------------------------------------------------------------ members
select pg_temp.login('00000000-0000-4000-8000-0000000058b1');
select throws_ok($$ select * from public.fund_member_summary('00000000-0000-4000-8000-0000000058f1') $$,
  '42501', 'Only admins can see the fund list', 'members can''t see the list');
select throws_ok($$ select public.set_fund_member('00000000-0000-4000-8000-0000000058f1',
  '00000000-0000-4000-8000-0000000058b1', 5000, 0) $$, '42501', 'Only admins can change the fund list',
  'members can''t change it');
select lives_ok($$ select public.fund_link_opened('00000000-0000-4000-8000-0000000058f1') $$,
  'opening the payment link is remembered');
select is((select count(*)::int from public.fund_members), 0, 'members can''t read the list rows');
select throws_ok($$ insert into public.fund_members (club_id, user_id, starter_fee_cents)
  values ('00000000-0000-4000-8000-0000000058f1', '00000000-0000-4000-8000-0000000058b1', 1) $$,
  '42501', null, 'no direct writes');

select pg_temp.login('00000000-0000-4000-8000-0000000058d1');
select throws_ok($$ select public.fund_link_opened('00000000-0000-4000-8000-0000000058f1') $$,
  '42501', 'Only club members can pay into the fund', 'outsiders can''t');

-- ------------------------------------------------------------------ admin
select pg_temp.login('00000000-0000-4000-8000-0000000058a1');
select is((select count(*)::int from public.fund_member_summary('00000000-0000-4000-8000-0000000058f1')), 3,
  'every active and paused member is listed');
select is(pg_temp.row_of('00000000-0000-4000-8000-0000000058b1'), '-|1500|0|t',
  'Bob: no fee yet, €15 confirmed (pending doesn''t count), opened the link');
select is(pg_temp.row_of('00000000-0000-4000-8000-0000000058c1'), '-|0|0|f', 'Cat: nothing yet');
select throws_ok($$ select public.set_fund_member('00000000-0000-4000-8000-0000000058f1',
  '00000000-0000-4000-8000-0000000058d1', 5000, 0) $$, 'P0001', 'That person isn''t in the club', 'club members only');
select throws_ok($$ select public.set_fund_member('00000000-0000-4000-8000-0000000058f1',
  '00000000-0000-4000-8000-0000000058b1', -1, 0) $$, 'P0001', 'Enter a starter''s fee up to €100,000', 'no negative fee');
select lives_ok($$ select public.set_fund_member('00000000-0000-4000-8000-0000000058f1',
  '00000000-0000-4000-8000-0000000058b1', 5000, -300) $$, 'the admin sets the fee and a correction');
select is(pg_temp.row_of('00000000-0000-4000-8000-0000000058b1'), '5000|1500|-300|t',
  'fee and correction saved; the link hint stays');

select * from finish();
rollback;
