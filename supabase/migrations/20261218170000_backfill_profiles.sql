-- Accounts created before the profile trigger existed (e.g. signing in to a fresh
-- project before the first deploy) have no profile row. Create them, using the same
-- Google-metadata mapping as handle_new_auth_user(). Idempotent.
insert into public.profiles (id, email, first_name, last_name, avatar_url)
select
  u.id,
  coalesce(u.email, ''),
  left(coalesce(nullif(m ->> 'given_name', ''), split_part(btrim(coalesce(m ->> 'full_name', m ->> 'name', '')), ' ', 1)), 60),
  left(coalesce(nullif(m ->> 'family_name', ''),
    btrim(substr(btrim(coalesce(m ->> 'full_name', m ->> 'name', '')),
                 char_length(split_part(btrim(coalesce(m ->> 'full_name', m ->> 'name', '')), ' ', 1)) + 1))), 60),
  case when coalesce(m ->> 'avatar_url', m ->> 'picture') like 'https://%'
        and char_length(coalesce(m ->> 'avatar_url', m ->> 'picture')) <= 1000
       then coalesce(m ->> 'avatar_url', m ->> 'picture') end
from auth.users u
cross join lateral (select coalesce(u.raw_user_meta_data, '{}'::jsonb) as m) meta
where not exists (select 1 from public.profiles p where p.id = u.id)
on conflict do nothing;
