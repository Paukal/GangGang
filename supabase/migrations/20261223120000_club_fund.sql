-- Club fund: a ledger, not a payment system. Money moves by ordinary bank transfer to the
-- admin's account; the app shows the account, amount and a ready reference (with a payment QR
-- code), members tap "I've paid", and the admin confirms it after seeing it in the bank.
-- Admins also record expenses (with a receipt photo) and payments made another way (cash).
--
-- * fund_settings: account number (IBAN), account holder, monthly amount (optional).
-- * fund_entries: contributions and expenses, pending / confirmed / rejected. Everyone in the
--   club sees the ledger; changes go through the functions below only.
-- * Notifications in a new 'fund' category: admins hear about reported payments, members hear
--   when theirs is confirmed or not found.

-- ------------------------------------------------------------------------------- categories

alter table public.notifications drop constraint notifications_category_check;
alter table public.notifications add constraint notifications_category_check check (category in (
  'availability_open', 'availability_reminder', 'organizer_assigned', 'organizer_summary',
  'organizer_replacement', 'event_created', 'event_updated', 'event_cancelled', 'event_reminder',
  'monthly_table_reminder', 'chat_message', 'announcement', 'poll', 'reaction', 'mention', 'photo',
  'poll_reminder', 'celebration', 'missed_messages', 'call', 'spontaneous', 'points', 'fund'));
alter table public.notification_preferences drop constraint notification_preferences_category_check;
alter table public.notification_preferences add constraint notification_preferences_category_check check (category in (
  'availability_open', 'availability_reminder', 'organizer_assigned', 'organizer_summary',
  'organizer_replacement', 'event_created', 'event_updated', 'event_cancelled', 'event_reminder',
  'monthly_table_reminder', 'chat_message', 'announcement', 'poll', 'reaction', 'mention', 'photo',
  'poll_reminder', 'celebration', 'missed_messages', 'call', 'spontaneous', 'points', 'fund'));

-- ------------------------------------------------------------------------------- tables

create table public.fund_settings (
  club_id       uuid primary key references public.clubs (id) on delete cascade,
  iban          text check (iban is null or iban ~ '^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$'),
  recipient     text check (recipient is null or char_length(recipient) between 1 and 70),
  monthly_cents integer check (monthly_cents is null or monthly_cents between 1 and 1000000),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create trigger fund_settings_updated_at before update on public.fund_settings
  for each row execute function public.set_updated_at();
alter table public.fund_settings enable row level security;
create policy fund_settings_select on public.fund_settings for select to authenticated
  using (public.is_club_member(club_id));
-- Writes only through set_fund_settings().
create policy fund_settings_no_insert on public.fund_settings for insert to authenticated with check (false);
create policy fund_settings_no_update on public.fund_settings for update to authenticated using (false);
create policy fund_settings_no_delete on public.fund_settings for delete to authenticated using (false);
grant select on public.fund_settings to authenticated;

create table public.fund_entries (
  id            uuid primary key default gen_random_uuid(),
  club_id       uuid not null references public.clubs (id) on delete cascade,
  kind          text not null check (kind in ('contribution', 'expense')),
  -- Contributions: who paid. Expenses: nobody (the fund paid).
  user_id       uuid references public.profiles (id) on delete set null,
  amount_cents  integer not null check (amount_cents between 1 and 10000000),
  -- Contributions for a month: its first day.
  period        date check (period is null or period = date_trunc('month', period)::date),
  note          text check (note is null or char_length(note) <= 200),
  receipt_path  text,
  status        text not null default 'pending' check (status in ('pending', 'confirmed', 'rejected')),
  created_by    uuid references public.profiles (id) on delete set null,
  confirmed_by  uuid references public.profiles (id) on delete set null,
  confirmed_at  timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  check (kind = 'expense' or user_id is not null or status <> 'pending')
);
create index fund_entries_club_idx on public.fund_entries (club_id, created_at desc);
create index fund_entries_user_idx on public.fund_entries (user_id);
create trigger fund_entries_updated_at before update on public.fund_entries
  for each row execute function public.set_updated_at();
alter table public.fund_entries enable row level security;
create policy fund_entries_select on public.fund_entries for select to authenticated
  using (public.is_club_member(club_id));
-- Writes only through the functions below.
create policy fund_entries_no_insert on public.fund_entries for insert to authenticated with check (false);
create policy fund_entries_no_update on public.fund_entries for update to authenticated using (false);
create policy fund_entries_no_delete on public.fund_entries for delete to authenticated using (false);
grant select on public.fund_entries to authenticated;

-- ------------------------------------------------------------------------------- receipts

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('fund-receipts', 'fund-receipts', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

-- Path: <club id>/<file>. Members of that club read; its admins upload and delete.
create function public.can_access_fund_receipt(p_name text, p_write boolean)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_parts text[] := storage.foldername(p_name);
begin
  if coalesce(array_length(v_parts, 1), 0) < 1 or v_parts[1] !~ '^[0-9a-f-]{36}$' then
    return false;
  end if;
  if p_write then
    return coalesce(public.is_club_admin(v_parts[1]::uuid), false);
  end if;
  return coalesce(public.is_club_member(v_parts[1]::uuid), false);
end;
$$;

create policy "fund receipts: members read" on storage.objects for select to authenticated
  using (bucket_id = 'fund-receipts' and public.can_access_fund_receipt(name, false));
create policy "fund receipts: admins upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'fund-receipts' and public.can_access_fund_receipt(name, true));
create policy "fund receipts: admins delete" on storage.objects for delete to authenticated
  using (bucket_id = 'fund-receipts' and public.can_access_fund_receipt(name, true));

-- ------------------------------------------------------------------------------- helpers

-- "€12.50"
create function public.fund_money(p_cents integer)
returns text
language sql
immutable
set search_path = ''
as $$
  select '€' || case when p_cents % 100 = 0 then (p_cents / 100)::text
                     else to_char(p_cents / 100.0, 'FM999999990.00') end;
$$;

-- IBAN checksum (ISO 13616, mod 97). Input already upper-case without spaces.
create function public.iban_valid(p_iban text)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_s   text;
  v_num text := '';
  v_rem int := 0;
  v_ch  text;
  i     int;
begin
  if p_iban is null or p_iban !~ '^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$' then
    return false;
  end if;
  v_s := substr(p_iban, 5) || substr(p_iban, 1, 4);
  for i in 1 .. char_length(v_s) loop
    v_ch := substr(v_s, i, 1);
    v_num := v_num || case when v_ch ~ '[A-Z]' then (ascii(v_ch) - 55)::text else v_ch end;
  end loop;
  for i in 1 .. char_length(v_num) loop
    v_rem := (v_rem * 10 + substr(v_num, i, 1)::int) % 97;
  end loop;
  return v_rem = 1;
end;
$$;

-- ------------------------------------------------------------------------------- functions

create function public.set_fund_settings(p_club_id uuid, p_iban text, p_recipient text, p_monthly_cents integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_iban text := nullif(upper(regexp_replace(coalesce(p_iban, ''), '\s', '', 'g')), '');
  v_name text := nullif(btrim(coalesce(p_recipient, '')), '');
begin
  if not coalesce(public.is_club_admin(p_club_id), false) then
    raise exception 'Only admins can change the fund settings' using errcode = '42501';
  end if;
  if v_iban is not null and not public.iban_valid(v_iban) then
    raise exception 'That account number (IBAN) doesn''t look right' using errcode = 'P0001';
  end if;
  if v_name is not null and char_length(v_name) > 70 then
    raise exception 'The account holder name is too long' using errcode = 'P0001';
  end if;
  if p_monthly_cents is not null and (p_monthly_cents < 1 or p_monthly_cents > 1000000) then
    raise exception 'The monthly amount must be between €0.01 and €10,000' using errcode = 'P0001';
  end if;
  insert into public.fund_settings (club_id, iban, recipient, monthly_cents)
  values (p_club_id, v_iban, v_name, p_monthly_cents)
  on conflict (club_id) do update
    set iban = excluded.iban, recipient = excluded.recipient, monthly_cents = excluded.monthly_cents;
end;
$$;

-- A member says they've paid: a pending contribution; the club's admins are told.
create function public.report_fund_payment(p_club_id uuid, p_amount_cents integer, p_period date, p_note text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_id     uuid;
  v_name   text;
  v_period date := date_trunc('month', p_period)::date;
  v_admins uuid[];
begin
  if not coalesce(public.is_club_member(p_club_id), false) then
    raise exception 'Only club members can do this' using errcode = '42501';
  end if;
  if p_amount_cents is null or p_amount_cents < 1 or p_amount_cents > 10000000 then
    raise exception 'Enter an amount' using errcode = 'P0001';
  end if;
  if char_length(coalesce(p_note, '')) > 200 then
    raise exception 'The note is too long' using errcode = 'P0001';
  end if;
  if (select count(*) from public.fund_entries
       where club_id = p_club_id and user_id = v_uid and status = 'pending') >= 5 then
    raise exception 'You already have 5 payments waiting for confirmation' using errcode = 'P0001';
  end if;
  insert into public.fund_entries (club_id, kind, user_id, amount_cents, period, note, status, created_by)
  values (p_club_id, 'contribution', v_uid, p_amount_cents, v_period, nullif(btrim(p_note), ''), 'pending', v_uid)
  returning id into v_id;

  v_name := coalesce(public.member_short_name(v_uid), 'Someone');
  select array_agg(user_id) into v_admins from public.club_members
   where club_id = p_club_id and role = 'admin' and status = 'active' and user_id <> v_uid;
  if v_admins is not null then
    perform public.enqueue_notifications(
      p_club_id, v_admins, 'fund',
      '💶 ' || v_name || ' paid ' || public.fund_money(p_amount_cents) || ' to the fund',
      coalesce(to_char(v_period, 'FMMonth YYYY') || ' · ', '') || 'Confirm it when you see it in the bank.',
      '/fund', 'fund-report:' || v_id);
  end if;
  return v_id;
end;
$$;

-- Admin: the reported payment arrived (confirm) or didn't (reject). The member is told.
create function public.review_fund_entry(p_entry_id uuid, p_confirm boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_e public.fund_entries;
begin
  select * into v_e from public.fund_entries where id = p_entry_id for update;
  if v_e.id is null or not coalesce(public.is_club_admin(v_e.club_id), false) then
    raise exception 'Only admins can confirm payments' using errcode = '42501';
  end if;
  if v_e.status <> 'pending' then
    raise exception 'This payment was already handled' using errcode = 'P0001';
  end if;
  update public.fund_entries
     set status = case when coalesce(p_confirm, false) then 'confirmed' else 'rejected' end,
         confirmed_by = (select auth.uid()), confirmed_at = now()
   where id = v_e.id;
  if v_e.user_id is not null and v_e.user_id <> (select auth.uid()) then
    perform public.enqueue_notifications(
      v_e.club_id, array[v_e.user_id], 'fund',
      case when coalesce(p_confirm, false)
           then '✅ Your ' || public.fund_money(v_e.amount_cents) || ' payment is confirmed'
           else '❓ Your ' || public.fund_money(v_e.amount_cents) || ' payment wasn''t found' end,
      case when coalesce(p_confirm, false) then 'Thanks! It''s in the club fund.'
           else 'It isn''t in the bank yet. Check the transfer, or talk to an admin.' end,
      '/fund', 'fund-review:' || v_e.id);
  end if;
end;
$$;

-- Admin: record an expense, or a payment made another way (cash): confirmed straight away.
create function public.add_fund_entry(
  p_club_id uuid, p_kind text, p_user_id uuid, p_amount_cents integer, p_period date,
  p_note text, p_receipt_path text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if not coalesce(public.is_club_admin(p_club_id), false) then
    raise exception 'Only admins can add fund entries' using errcode = '42501';
  end if;
  if p_kind not in ('contribution', 'expense') then
    raise exception 'Unknown entry type' using errcode = 'P0001';
  end if;
  if p_amount_cents is null or p_amount_cents < 1 or p_amount_cents > 10000000 then
    raise exception 'Enter an amount' using errcode = 'P0001';
  end if;
  if p_kind = 'contribution' and not exists (
       select 1 from public.club_members where club_id = p_club_id and user_id = p_user_id) then
    raise exception 'Pick who paid' using errcode = 'P0001';
  end if;
  if p_kind = 'expense' and nullif(btrim(coalesce(p_note, '')), '') is null then
    raise exception 'Say what the money was spent on' using errcode = 'P0001';
  end if;
  if char_length(coalesce(p_note, '')) > 200 then
    raise exception 'The note is too long' using errcode = 'P0001';
  end if;
  if p_receipt_path is not null and split_part(p_receipt_path, '/', 1) <> p_club_id::text then
    raise exception 'Bad receipt' using errcode = 'P0001';
  end if;
  insert into public.fund_entries (club_id, kind, user_id, amount_cents, period, note, receipt_path,
                                   status, created_by, confirmed_by, confirmed_at)
  values (p_club_id, p_kind, case when p_kind = 'contribution' then p_user_id end, p_amount_cents,
          case when p_kind = 'contribution' then date_trunc('month', p_period)::date end,
          nullif(btrim(p_note), ''), p_receipt_path, 'confirmed',
          (select auth.uid()), (select auth.uid()), now())
  returning id into v_id;
  return v_id;
end;
$$;

-- Admins delete any entry; members take back their own payment report while it's pending.
-- Returns the receipt path (if any) so the app removes the photo too.
create function public.delete_fund_entry(p_entry_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_e public.fund_entries;
begin
  select * into v_e from public.fund_entries where id = p_entry_id;
  if v_e.id is null then
    return null;
  end if;
  if not (coalesce(public.is_club_admin(v_e.club_id), false)
          or (v_e.user_id = (select auth.uid()) and v_e.status = 'pending')) then
    raise exception 'You can''t remove this entry' using errcode = '42501';
  end if;
  delete from public.fund_entries where id = v_e.id;
  return v_e.receipt_path;
end;
$$;

-- ------------------------------------------------------------------------------- privileges

revoke execute on function public.can_access_fund_receipt(text, boolean) from public, anon;
grant execute on function public.can_access_fund_receipt(text, boolean) to authenticated;
revoke execute on function public.fund_money(integer) from public, anon, authenticated;
revoke execute on function public.iban_valid(text) from public, anon, authenticated;
revoke execute on function public.set_fund_settings(uuid, text, text, integer) from public, anon;
revoke execute on function public.report_fund_payment(uuid, integer, date, text) from public, anon;
revoke execute on function public.review_fund_entry(uuid, boolean) from public, anon;
revoke execute on function public.add_fund_entry(uuid, text, uuid, integer, date, text, text) from public, anon;
revoke execute on function public.delete_fund_entry(uuid) from public, anon;
grant execute on function public.set_fund_settings(uuid, text, text, integer) to authenticated;
grant execute on function public.report_fund_payment(uuid, integer, date, text) to authenticated;
grant execute on function public.review_fund_entry(uuid, boolean) to authenticated;
grant execute on function public.add_fund_entry(uuid, text, uuid, integer, date, text, text) to authenticated;
grant execute on function public.delete_fund_entry(uuid) to authenticated;
