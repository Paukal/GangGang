begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select plan(17);
create function pg_temp.ident(suffix text) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-0000000061' || suffix)::uuid
$$;
create function pg_temp.secret() returns text language sql as $$
  select decrypted_secret from vault.decrypted_secrets where name='push_dispatch_secret'
$$;
create function pg_temp.queue(p_id text) returns void language sql as $$
  insert into public.notification_deliveries(id,club_id,user_id,title,collapse_key)
    values(pg_temp.ident(p_id),pg_temp.ident('c1'),pg_temp.ident('a1'),'Test','test')
$$;
create function pg_temp.claim() returns jsonb language plpgsql as $$
begin
  update public.notification_deliveries set next_attempt_at=now();
  return public.claim_push_deliveries(pg_temp.secret());
end;
$$;
create function pg_temp.complete(p_id text,attempt int,result jsonb) returns void language sql as $$
  select public.complete_push_deliveries(pg_temp.secret(),
    jsonb_build_array(jsonb_build_object('id',pg_temp.ident(p_id),'attempt',attempt) || result))
$$;
insert into auth.users (id,email) select pg_temp.ident(x), x || '@targets.test' from unnest(array['a1','b1']) x;
insert into public.clubs(id,name) values (pg_temp.ident('c1'),'Push Club');
insert into public.club_settings(club_id) values (pg_temp.ident('c1'));
insert into public.club_members(club_id,user_id,role,status)
  select pg_temp.ident('c1'),pg_temp.ident(x),'member','active' from unnest(array['a1','b1']) x;
insert into public.push_subscriptions(user_id,endpoint,p256dh,auth)
  select pg_temp.ident('a1'),'https://push.example/'||x,'k','a' from unnest(array['one','two','three']) x;

select pg_temp.queue('01');
select is(jsonb_array_length(pg_temp.claim()->0->'subscriptions'),3,'all devices leased');
select pg_temp.complete('01',1,'{"sent":["https://push.example/one"],"gone":["https://push.example/three"],"error":"503"}');
select is((select status from public.notification_deliveries where id=pg_temp.ident('01')),'pending','one transient failure remains');
select is((select count(*) from public.push_subscriptions),2::bigint,'gone endpoint retired');
insert into public.push_subscriptions(user_id,endpoint,p256dh,auth) values (pg_temp.ident('a1'),'https://push.example/new','k','a');
select is(jsonb_path_query_array(pg_temp.claim(),'$[*].subscriptions[*].endpoint'),
          '["https://push.example/two"]'::jsonb,'only transient failure retried, excluding new and successful devices');
select pg_temp.complete('01',1,'{"gone":["https://push.example/two"]}');
select is((select status from public.notification_deliveries where id=pg_temp.ident('01')),'sending','stale completion ignored');
select pg_temp.complete('01',2,'{"sent":["https://push.example/two"]}');
select is((select status from public.notification_deliveries where id=pg_temp.ident('01')),'sent','settled after retry');
select is(pg_temp.claim(),'[]'::jsonb,'success not retried');

select pg_temp.queue('02');
select pg_temp.claim();
update public.push_subscriptions set user_id=pg_temp.ident('b1') where endpoint='https://push.example/one';
update public.push_subscriptions set auth='renewed' where endpoint='https://push.example/two';
select pg_temp.complete('02',1,'{"gone":["https://push.example/one","https://push.example/two"],"sent":["https://push.example/new"]}');
select is((select count(*) from public.push_subscriptions),3::bigint,'late gone results spare reassigned and refreshed subscriptions');
select is(pg_temp.claim(),'[]'::jsonb,'no retry to a changed device');

select pg_temp.queue('03');
select pg_temp.claim();
select pg_temp.complete('03',1,'{"failed":["https://push.example/two"],"error":"400, 503"}');
select is(jsonb_path_query_array(pg_temp.claim(),'$[*].subscriptions[*].endpoint'),
          '["https://push.example/new"]'::jsonb,'permanent client errors excluded from retry');
select pg_temp.complete('03',2,'{"sent":["https://push.example/new"]}');
select is((select status from public.notification_deliveries where id=pg_temp.ident('03')),'failed','permanent failure remains visible');

select pg_temp.queue('04');
select pg_temp.claim() from generate_series(1,5);
select is(pg_temp.claim(),'[]'::jsonb,'lost results cannot cause unlimited retries');
select is((select status from public.notification_deliveries where id=pg_temp.ident('04')),'failed','exhausted lease recorded');
select pg_temp.queue('06');
update public.notification_deliveries set status='sending',attempts=1 where id=pg_temp.ident('06');
select public.complete_push_deliveries(pg_temp.secret(),
  jsonb_build_array(jsonb_build_object('id',pg_temp.ident('06'),'error','503')));
select is((select status from public.notification_deliveries where id=pg_temp.ident('06')),'sending','untracked legacy work cannot settle as skipped');
select is(pg_temp.claim()->0->>'attempt','2','legacy lease retries with a device snapshot');
select pg_temp.complete('06',2,'{"sent":["https://push.example/two","https://push.example/new"]}');
select pg_temp.queue('05');
update public.club_members set status='former' where user_id=pg_temp.ident('a1');
select is(pg_temp.claim(),'[]'::jsonb,'removal prevents dispatch of queued content');
select is((select status from public.notification_deliveries where id=pg_temp.ident('05')),'skipped','no retry after removal');
select * from finish();
rollback;
