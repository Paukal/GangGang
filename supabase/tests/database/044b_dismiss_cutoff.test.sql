-- A dismissal is tied to one delivery, even when newer pushes are in the same batch.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select plan(6);

create function pg_temp.ident(suffix text) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-000000044b' || suffix)::uuid
$$;

insert into auth.users (id, email) values (pg_temp.ident('a1'), 'dismiss@cutoff.test');
insert into public.clubs (id, name) values (pg_temp.ident('f1'), 'Dismiss Cutoff');
insert into public.club_settings (club_id) values (pg_temp.ident('f1'));
insert into public.club_members (club_id, user_id, role, status)
values (pg_temp.ident('f1'), pg_temp.ident('a1'), 'member', 'active');

-- Insert before subscribing so the fixture can assign explicit queue timestamps.
insert into public.notifications (id, club_id, user_id, category, title, dedupe_key, url, created_at)
values
  (pg_temp.ident('01'), pg_temp.ident('f1'), pg_temp.ident('a1'), 'mention', 'Earlier', 'cutoff-earlier',
   '/chat/general?message=earlier', now() - interval '5 minutes'),
  (pg_temp.ident('02'), pg_temp.ident('f1'), pg_temp.ident('a1'), 'mention', 'Later', 'cutoff-later',
   '/chat/general?message=later', now() - interval '1 minute');
insert into public.push_subscriptions (user_id, endpoint, p256dh, auth)
values (pg_temp.ident('a1'), 'https://push.example/dismiss-cutoff', 'k', 'a');
insert into public.notification_deliveries (club_id, user_id, notification_id, collapse_key, title, url, created_at)
select n.club_id, n.user_id, n.id, 'chat:' || replace(c.id::text, '-', ''), n.title, n.url, n.created_at
from public.notifications n
join public.chat_channels c on c.club_id = n.club_id and c.slug = 'general'
where n.id in (pg_temp.ident('01'), pg_temp.ident('02'));

create temp table claimed_dismisses as
select e ->> 'title' as title, e ->> 'dismiss' as token
from jsonb_array_elements(public.claim_push_deliveries(
  (select decrypted_secret from vault.decrypted_secrets where name = 'push_dispatch_secret')
)) e
where e ->> 'title' in ('Earlier', 'Later');

select is((select count(token)::int from claimed_dismisses), 2, 'both dismiss tokens were issued in one claim');
select public.run_push_action((select token from claimed_dismisses where title = 'Earlier'));
select is((select array_agg(title order by title) from public.notifications
            where id in (pg_temp.ident('01'), pg_temp.ident('02')) and read_at is null),
          array['Later'], 'dismissing the older delivery leaves the newer notification unread');

update public.notifications set read_at = null where id = pg_temp.ident('01');
select throws_ok($$ select public.run_push_action((select token from claimed_dismisses where title = 'Earlier')) $$,
                 'P0001', 'This button has expired', 'a used dismiss token cannot run again');
select is((select read_at from public.notifications where id = pg_temp.ident('01')), null::timestamptz,
          'replaying the dismiss token leaves the older notification unread');

select public.run_push_action((select token from claimed_dismisses where title = 'Later'));
select is((select count(*)::int from public.notifications
            where id in (pg_temp.ident('01'), pg_temp.ident('02')) and read_at is null), 0,
          'the newer delivery can dismiss notifications up to its own timestamp');

create temp table read_button as
select public.new_push_action(pg_temp.ident('a1'), 'read', pg_temp.ident('ff')) as token;
select public.run_push_action((select token from read_button));
select lives_ok($$ select public.run_push_action((select token from read_button)) $$,
                'other push actions preserve their existing token behavior');

select * from finish();
rollback;
