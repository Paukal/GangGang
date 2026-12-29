-- Club fund: an optional payment link (e.g. a Swedbank money request link the admin creates in
-- their bank app). The fund page shows a "Pay with Swedbank" button that opens it.

alter table public.fund_settings
  add column pay_link text
    constraint fund_settings_pay_link_check
    check (pay_link is null or (pay_link ~ '^https://[^\s]+$' and char_length(pay_link) <= 500));

grant select (pay_link) on public.fund_settings to authenticated;

create or replace function public.set_fund_pay_link(p_club_id uuid, p_link text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_link text := nullif(btrim(coalesce(p_link, '')), '');
begin
  if not coalesce(public.is_club_admin(p_club_id), false) then
    raise exception 'Only admins can change the fund settings' using errcode = '42501';
  end if;
  if v_link is not null and (v_link !~ '^https://[^\s]+$' or char_length(v_link) > 500) then
    raise exception 'Paste the whole payment link (it starts with https://)' using errcode = 'P0001';
  end if;
  insert into public.fund_settings (club_id, pay_link)
  values (p_club_id, v_link)
  on conflict (club_id) do update set pay_link = excluded.pay_link;
end;
$$;

revoke all on function public.set_fund_pay_link(uuid, text) from public, anon;
grant execute on function public.set_fund_pay_link(uuid, text) to authenticated;
