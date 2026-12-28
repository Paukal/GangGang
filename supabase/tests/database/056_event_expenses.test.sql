-- pgTAP: event expenses (split the bill) and paying back.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(22);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000056a1', 'a@split.test', '{"given_name":"Ann"}'),
  ('00000000-0000-4000-8000-0000000056b1', 'b@split.test', '{"given_name":"Bob"}'),
  ('00000000-0000-4000-8000-0000000056c1', 'c@split.test', '{"given_name":"Cat"}'),
  ('00000000-0000-4000-8000-0000000056d1', 'd@split.test', '{"given_name":"Dan"}');
insert into public.clubs (id, name) values ('00000000-0000-4000-8000-0000000056f1', 'Split Club');
insert into public.club_settings (club_id) values ('00000000-0000-4000-8000-0000000056f1');
insert into public.club_members (club_id, user_id, role, status) values
  ('00000000-0000-4000-8000-0000000056f1', '00000000-0000-4000-8000-0000000056a1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000056f1', '00000000-0000-4000-8000-0000000056b1', 'member', 'active'),
  ('00000000-0000-4000-8000-0000000056f1', '00000000-0000-4000-8000-0000000056c1', 'member', 'active');
-- Dan isn't in the club.
insert into public.events (id, club_id, request_id, week_start, category, title, starts_at)
values ('00000000-0000-4000-8000-0000000056e1', '00000000-0000-4000-8000-0000000056f1', gen_random_uuid(),
        '2026-12-07', 'weekly', 'Bowling', '2026-12-10 18:00+02');

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
$$;
create function pg_temp.shares(p jsonb) returns jsonb language sql as $$ select p $$;
create temp table t (k text primary key, id uuid);
grant all on t to authenticated;

-- ------------------------------------------------------------------ adding
select pg_temp.login('00000000-0000-4000-8000-0000000056b1');
select throws_ok($$ select public.save_event_expense('00000000-0000-4000-8000-0000000056e1', null::uuid, 'Lanes', 3000,
  '00000000-0000-4000-8000-0000000056b1',
  '[{"user_id":"00000000-0000-4000-8000-0000000056b1","cents":1000},{"user_id":"00000000-0000-4000-8000-0000000056c1","cents":1000}]') $$,
  'P0001', 'The shares must add up to the total', 'shares must add up');
select throws_ok($$ select public.save_event_expense('00000000-0000-4000-8000-0000000056e1', null::uuid, 'Lanes', 1000,
  '00000000-0000-4000-8000-0000000056b1',
  '[{"user_id":"00000000-0000-4000-8000-0000000056d1","cents":1000}]') $$,
  'P0001', 'Only club members can share an expense', 'only members share');
select throws_ok($$ select public.save_event_expense('00000000-0000-4000-8000-0000000056e1', null::uuid, '  ', 1000,
  '00000000-0000-4000-8000-0000000056b1', '[{"user_id":"00000000-0000-4000-8000-0000000056b1","cents":1000}]') $$,
  'P0001', 'Give it a name (up to 80 characters)', 'needs a name');
select throws_ok($$ select public.save_event_expense('00000000-0000-4000-8000-0000000056e1', null::uuid, 'Lanes', 1000,
  '00000000-0000-4000-8000-0000000056b1', '[]') $$,
  'P0001', 'Pick who shares it', 'needs people');
select throws_ok($$ select public.save_event_expense('00000000-0000-4000-8000-0000000056e1', null::uuid, 'Lanes', 1000,
  '00000000-0000-4000-8000-0000000056b1',
  '[{"user_id":"00000000-0000-4000-8000-0000000056b1","cents":500},{"user_id":"00000000-0000-4000-8000-0000000056b1","cents":500}]') $$,
  'P0001', 'Pick who shares it', 'no one twice');
-- Bob paid €30 for lanes, split three ways.
insert into t select 'lanes', public.save_event_expense('00000000-0000-4000-8000-0000000056e1', null::uuid, ' Lanes ', 3000,
  '00000000-0000-4000-8000-0000000056b1',
  '[{"user_id":"00000000-0000-4000-8000-0000000056a1","cents":1000},{"user_id":"00000000-0000-4000-8000-0000000056b1","cents":1000},{"user_id":"00000000-0000-4000-8000-0000000056c1","cents":1000}]');
select is((select title || ' ' || amount_cents from public.event_expenses where id = (select id from t where k = 'lanes')),
  'Lanes 3000', 'saved, name trimmed');
select is((select sum(amount_cents)::int from public.event_expense_shares where expense_id = (select id from t where k = 'lanes')),
  3000, 'shares saved');
reset role;
select is((select count(*)::int from public.notifications where category = 'expense' and dedupe_key = 'expense:' || (select id from t where k = 'lanes')),
  2, 'Ann and Cat hear their share, Bob doesn''t');
select is((select body from public.notifications where user_id = '00000000-0000-4000-8000-0000000056c1' and category = 'expense'),
  'Your share: €10 to Bob · Bowling', 'with their share');

select pg_temp.login('00000000-0000-4000-8000-0000000056c1');
select is((select count(*)::int from public.event_expenses), 1, 'members see expenses');
select throws_ok($$ insert into public.event_expenses (club_id, event_id, title, amount_cents, paid_by)
  values ('00000000-0000-4000-8000-0000000056f1', '00000000-0000-4000-8000-0000000056e1', 'x', 1, '00000000-0000-4000-8000-0000000056c1') $$,
  '42501', null, 'no direct writes');
select throws_ok($$ select public.save_event_expense('00000000-0000-4000-8000-0000000056e1', (select id from t where k = 'lanes'),
  'Lanes', 3000, '00000000-0000-4000-8000-0000000056c1', '[{"user_id":"00000000-0000-4000-8000-0000000056c1","cents":3000}]') $$,
  '42501', 'Only whoever added or paid it can change it', 'others can''t change it');
select throws_ok($$ select public.delete_event_expense((select id from t where k = 'lanes')) $$,
  '42501', 'Only whoever added or paid it can delete it', 'or delete it');

-- ------------------------------------------------------------------ paying back
select throws_ok($$ select public.record_event_settlement('00000000-0000-4000-8000-0000000056e1',
  '00000000-0000-4000-8000-0000000056a1', '00000000-0000-4000-8000-0000000056b1', 1000) $$,
  '42501', 'Only the two people involved can mark this as paid', 'only the two people involved');
insert into t select 'paid', public.record_event_settlement('00000000-0000-4000-8000-0000000056e1',
  '00000000-0000-4000-8000-0000000056c1', '00000000-0000-4000-8000-0000000056b1', 1000);
reset role;
select is((select title from public.notifications where dedupe_key = 'settlement:' || (select id from t where k = 'paid')),
  '💸 Cat paid you back €10', 'Bob hears about it');
select pg_temp.login('00000000-0000-4000-8000-0000000056b1');
select throws_ok($$ select public.delete_event_settlement((select id from t where k = 'paid')) $$,
  '42501', 'Only whoever marked it can undo it', 'only whoever marked it undoes it');
select lives_ok($$ select public.record_event_settlement('00000000-0000-4000-8000-0000000056e1',
  '00000000-0000-4000-8000-0000000056a1', '00000000-0000-4000-8000-0000000056b1', 1000) $$,
  'the receiver can mark it too');
reset role;
select is((select title from public.notifications where user_id = '00000000-0000-4000-8000-0000000056a1'
            and dedupe_key like 'settlement:%'),
  '✅ Bob marked your €10 to them as paid', 'the payer hears about it');

-- ------------------------------------------------------------------ changing and deleting
select pg_temp.login('00000000-0000-4000-8000-0000000056a1');
select lives_ok($$ select public.save_event_expense('00000000-0000-4000-8000-0000000056e1', (select id from t where k = 'lanes'),
  'Lanes + shoes', 3600, '00000000-0000-4000-8000-0000000056b1',
  '[{"user_id":"00000000-0000-4000-8000-0000000056b1","cents":1800},{"user_id":"00000000-0000-4000-8000-0000000056c1","cents":1800}]') $$,
  'an admin can change it');
select is((select count(*)::int from public.event_expense_shares where expense_id = (select id from t where k = 'lanes')),
  2, 'shares replaced');
select lives_ok($$ select public.delete_event_expense((select id from t where k = 'lanes')) $$, 'and delete it');
select is((select count(*)::int from public.event_expense_shares), 0, 'shares go with it');

select finish();
rollback;
