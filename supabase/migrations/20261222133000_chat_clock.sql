-- Let clients account for a slow or fast device clock without extending the
-- retry window. send_message_before still enforces the original absolute cutoff.
create function public.chat_server_time()
returns timestamptz language sql volatile security invoker set search_path = ''
as $$ select pg_catalog.clock_timestamp() $$;

revoke all on function public.chat_server_time() from public, anon;
grant execute on function public.chat_server_time() to authenticated;
