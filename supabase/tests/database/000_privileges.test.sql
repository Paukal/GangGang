-- pgTAP: schema-wide privilege guard rails. Fails when a migration forgets RLS
-- or leaves a function callable by PUBLIC/anon (Postgres' default).
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(4);

select is(
  array(
    select c.relname::text from pg_class c
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
      and not c.relrowsecurity
    order by 1
  ),
  array[]::text[],
  'every public table has RLS enabled'
);

select is(
  array(
    select c.relname::text from pg_class c
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm')
      and (has_table_privilege('anon', c.oid, 'select,insert,update,delete'))
    order by 1
  ),
  array[]::text[],
  'anon has no table privileges in public'
);

select is(
  array(
    select p.oid::regprocedure::text from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and has_function_privilege('anon', p.oid, 'execute')
    order by 1
  ),
  array[]::text[],
  'no public function is executable by anon/PUBLIC'
);

-- Allow-list of RPCs/helpers callable by signed-in users. Extend deliberately.
select is(
  array(
    select p.oid::regprocedure::text from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and has_function_privilege('authenticated', p.oid, 'execute')
    order by 1
  ),
  array[
    'accept_invitation()',
    'can_read_avatar_folder(text)',
    'is_club_admin(uuid)',
    'is_club_member(uuid)',
    'shares_club_with(uuid)'
  ],
  'only allow-listed functions are executable by authenticated'
);

select * from finish();
rollback;
