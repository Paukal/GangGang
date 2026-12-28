-- Event expenses (split the bill), for upcoming and past events:
-- * Anyone in the club adds what was paid for an event: what, how much, who paid and who shares
--   it (equally or exact amounts). Amounts are euro cents.
-- * The app works out balances and the fewest payments to settle up. When someone pays a debt
--   back, either side (or an admin) marks it as paid: that's a settlement.
-- * Whoever added an expense, whoever paid it, or an admin can change or delete it.
-- * Writes go through RPCs so the shares always add up to the total.
-- * Notifications in a new 'expense' category: people who owe get told their share, and the
--   other side hears about a payment back.

alter table public.notifications drop constraint notifications_category_check;
alter table public.notifications add constraint notifications_category_check check (category in (
  'availability_open', 'availability_reminder', 'organizer_assigned', 'organizer_summary',
  'organizer_replacement', 'event_created', 'event_updated', 'event_cancelled', 'event_reminder',
  'monthly_table_reminder', 'chat_message', 'announcement', 'poll', 'reaction', 'mention', 'photo',
  'poll_reminder', 'celebration', 'missed_messages', 'call', 'spontaneous', 'points', 'fund',
  'expense'));
alter table public.notification_preferences drop constraint notification_preferences_category_check;
alter table public.notification_preferences add constraint notification_preferences_category_check check (category in (
  'availability_open', 'availability_reminder', 'organizer_assigned', 'organizer_summary',
  'organizer_replacement', 'event_created', 'event_updated', 'event_cancelled', 'event_reminder',
  'monthly_table_reminder', 'chat_message', 'announcement', 'poll', 'reaction', 'mention', 'photo',
  'poll_reminder', 'celebration', 'missed_messages', 'call', 'spontaneous', 'points', 'fund',
  'expense'));

-- ------------------------------------------------------------------------------- tables

create table public.event_expenses (
  id           uuid primary key default gen_random_uuid(),
  club_id      uuid not null references public.clubs (id) on delete cascade,
  event_id     uuid not null references public.events (id) on delete cascade,
  title        text not null check (char_length(title) between 1 and 80),
  amount_cents integer not null check (amount_cents between 1 and 10000000),
  paid_by      uuid not null references public.profiles (id) on delete cascade,
  created_by   uuid references public.profiles (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index event_expenses_event_idx on public.event_expenses (event_id, created_at);
create trigger event_expenses_updated_at before update on public.event_expenses
  for each row execute function public.set_updated_at();
alter table public.event_expenses enable row level security;
create policy "members read" on public.event_expenses
  for select to authenticated using (public.is_club_member(club_id));
grant select on public.event_expenses to authenticated;

create table public.event_expense_shares (
  expense_id   uuid not null references public.event_expenses (id) on delete cascade,
  user_id      uuid not null references public.profiles (id) on delete cascade,
  club_id      uuid not null references public.clubs (id) on delete cascade,
  event_id     uuid not null references public.events (id) on delete cascade,
  amount_cents integer not null check (amount_cents between 0 and 10000000),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (expense_id, user_id)
);
create index event_expense_shares_event_idx on public.event_expense_shares (event_id);
create trigger event_expense_shares_updated_at before update on public.event_expense_shares
  for each row execute function public.set_updated_at();
alter table public.event_expense_shares enable row level security;
create policy "members read" on public.event_expense_shares
  for select to authenticated using (public.is_club_member(club_id));
grant select on public.event_expense_shares to authenticated;

create table public.event_settlements (
  id           uuid primary key default gen_random_uuid(),
  club_id      uuid not null references public.clubs (id) on delete cascade,
  event_id     uuid not null references public.events (id) on delete cascade,
  from_user    uuid not null references public.profiles (id) on delete cascade,
  to_user      uuid not null references public.profiles (id) on delete cascade,
  amount_cents integer not null check (amount_cents between 1 and 10000000),
  created_by   uuid references public.profiles (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  check (from_user <> to_user)
);
create index event_settlements_event_idx on public.event_settlements (event_id, created_at);
create trigger event_settlements_updated_at before update on public.event_settlements
  for each row execute function public.set_updated_at();
alter table public.event_settlements enable row level security;
create policy "members read" on public.event_settlements
  for select to authenticated using (public.is_club_member(club_id));
grant select on public.event_settlements to authenticated;

-- ------------------------------------------------------------------------------- helpers

create function public.expense_member(p_club_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.club_members m
                  where m.club_id = p_club_id and m.user_id = p_user_id
                    and m.status in ('active', 'paused'));
$$;

-- ------------------------------------------------------------------------------- expenses

-- p_shares: [{"user_id": "...", "cents": 1250}, …], adding up to p_amount_cents.
-- p_expense_id null adds a new expense; otherwise changes that one. Returns the expense id.
create function public.save_event_expense(
  p_event_id uuid, p_expense_id uuid, p_title text, p_amount_cents integer, p_paid_by uuid,
  p_shares jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_event  public.events;
  v_old    public.event_expenses;
  v_title  text := btrim(coalesce(p_title, ''));
  v_id     uuid;
  v_count    integer;
  v_distinct integer;
  v_sum      bigint;
  v_no_user  boolean;
  v_negative boolean;
  v_name   text;
  v_payer  text;
  r        record;
begin
  select * into v_event from public.events where id = p_event_id;
  if v_event.id is null or not coalesce(public.is_club_member(v_event.club_id), false) then
    raise exception 'Event not found' using errcode = 'P0001';
  end if;
  if p_expense_id is not null then
    select * into v_old from public.event_expenses where id = p_expense_id and event_id = p_event_id;
    if v_old.id is null then
      raise exception 'This expense is gone' using errcode = 'P0001';
    end if;
    if not (v_old.created_by = v_uid or v_old.paid_by = v_uid
            or coalesce(public.is_club_admin(v_event.club_id), false)) then
      raise exception 'Only whoever added or paid it can change it' using errcode = '42501';
    end if;
  end if;
  if char_length(v_title) not between 1 and 80 then
    raise exception 'Give it a name (up to 80 characters)' using errcode = 'P0001';
  end if;
  if p_amount_cents is null or p_amount_cents not between 1 and 10000000 then
    raise exception 'Enter an amount up to €100,000' using errcode = 'P0001';
  end if;
  if p_paid_by is null or not public.expense_member(v_event.club_id, p_paid_by) then
    raise exception 'Pick who paid' using errcode = 'P0001';
  end if;
  if p_shares is null or jsonb_typeof(p_shares) <> 'array' or jsonb_array_length(p_shares) = 0 then
    raise exception 'Pick who shares it' using errcode = 'P0001';
  end if;
  if jsonb_array_length(p_shares) > 100 then
    raise exception 'Too many people' using errcode = 'P0001';
  end if;

  begin
    select count(*), count(distinct s.user_id), sum(s.cents),
           coalesce(bool_or(s.user_id is null), false),
           coalesce(bool_or(s.cents is null or s.cents < 0), false)
      into v_count, v_distinct, v_sum, v_no_user, v_negative
      from jsonb_to_recordset(p_shares) as s(user_id uuid, cents integer);
  exception when others then
    raise exception 'Pick who shares it' using errcode = 'P0001';
  end;
  if v_no_user or v_distinct <> v_count then
    raise exception 'Pick who shares it' using errcode = 'P0001';
  end if;
  if v_negative then
    raise exception 'Shares can''t be negative' using errcode = 'P0001';
  end if;
  if exists (select 1 from jsonb_to_recordset(p_shares) as s(user_id uuid, cents integer)
              where not public.expense_member(v_event.club_id, s.user_id)) then
    raise exception 'Only club members can share an expense' using errcode = 'P0001';
  end if;
  if v_sum <> p_amount_cents then
    raise exception 'The shares must add up to the total' using errcode = 'P0001';
  end if;

  if v_old.id is null then
    insert into public.event_expenses (club_id, event_id, title, amount_cents, paid_by, created_by)
    values (v_event.club_id, p_event_id, v_title, p_amount_cents, p_paid_by, v_uid)
    returning id into v_id;
  else
    update public.event_expenses
       set title = v_title, amount_cents = p_amount_cents, paid_by = p_paid_by
     where id = v_old.id;
    v_id := v_old.id;
    delete from public.event_expense_shares where expense_id = v_id;
  end if;
  insert into public.event_expense_shares (expense_id, user_id, club_id, event_id, amount_cents)
  select v_id, s.user_id, v_event.club_id, p_event_id, s.cents
    from jsonb_to_recordset(p_shares) as s(user_id uuid, cents integer);

  -- New expense: everyone who now owes something hears their share.
  if v_old.id is null then
    v_name := public.member_short_name(v_uid);
    v_payer := case when p_paid_by = v_uid then null else public.member_short_name(p_paid_by) end;
    for r in select s.user_id, s.cents from jsonb_to_recordset(p_shares) as s(user_id uuid, cents integer)
              where s.cents > 0 and s.user_id <> p_paid_by and s.user_id <> v_uid loop
      perform public.enqueue_notifications(
        v_event.club_id, array[r.user_id], 'expense',
        '🧾 ' || v_name || ' added ' || v_title || ' · ' || public.fund_money(p_amount_cents),
        'Your share: ' || public.fund_money(r.cents) || ' to ' || coalesce(v_payer, v_name)
          || ' · ' || v_event.title,
        '/events/' || p_event_id,
        'expense:' || v_id);
    end loop;
  end if;
  return v_id;
end;
$$;

create function public.delete_event_expense(p_expense_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_e   public.event_expenses;
begin
  select * into v_e from public.event_expenses where id = p_expense_id;
  if v_e.id is null or not coalesce(public.is_club_member(v_e.club_id), false) then
    raise exception 'This expense is gone' using errcode = 'P0001';
  end if;
  if not (v_e.created_by = v_uid or v_e.paid_by = v_uid
          or coalesce(public.is_club_admin(v_e.club_id), false)) then
    raise exception 'Only whoever added or paid it can delete it' using errcode = '42501';
  end if;
  delete from public.event_expenses where id = v_e.id;
end;
$$;

-- ------------------------------------------------------------------------------- paying back

-- p_from paid p_to back. Either of them (or an admin) can record it.
create function public.record_event_settlement(
  p_event_id uuid, p_from uuid, p_to uuid, p_amount_cents integer)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_event public.events;
  v_id    uuid;
  v_other uuid;
begin
  select * into v_event from public.events where id = p_event_id;
  if v_event.id is null or not coalesce(public.is_club_member(v_event.club_id), false) then
    raise exception 'Event not found' using errcode = 'P0001';
  end if;
  if p_from is null or p_to is null or p_from = p_to
     or not public.expense_member(v_event.club_id, p_from)
     or not public.expense_member(v_event.club_id, p_to) then
    raise exception 'Pick who paid whom' using errcode = 'P0001';
  end if;
  if not (v_uid in (p_from, p_to) or coalesce(public.is_club_admin(v_event.club_id), false)) then
    raise exception 'Only the two people involved can mark this as paid' using errcode = '42501';
  end if;
  if p_amount_cents is null or p_amount_cents not between 1 and 10000000 then
    raise exception 'Enter an amount up to €100,000' using errcode = 'P0001';
  end if;
  insert into public.event_settlements (club_id, event_id, from_user, to_user, amount_cents, created_by)
  values (v_event.club_id, p_event_id, p_from, p_to, p_amount_cents, v_uid)
  returning id into v_id;

  -- Tell whoever didn't record it (both, when an admin did).
  for v_other in select u from unnest(array[p_from, p_to]) u where u <> v_uid loop
    perform public.enqueue_notifications(
      v_event.club_id, array[v_other], 'expense',
      case when v_other = p_to
           then '💸 ' || public.member_short_name(p_from) || ' paid you back '
                || public.fund_money(p_amount_cents)
           else '✅ ' || public.member_short_name(v_uid) || ' marked your '
                || public.fund_money(p_amount_cents) || ' to '
                || case when v_uid = p_to then 'them' else public.member_short_name(p_to) end
                || ' as paid' end,
      v_event.title,
      '/events/' || p_event_id,
      'settlement:' || v_id);
  end loop;
  return v_id;
end;
$$;

create function public.delete_event_settlement(p_settlement_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_s   public.event_settlements;
begin
  select * into v_s from public.event_settlements where id = p_settlement_id;
  if v_s.id is null or not coalesce(public.is_club_member(v_s.club_id), false) then
    raise exception 'This payment is gone' using errcode = 'P0001';
  end if;
  if not (v_s.created_by = v_uid or coalesce(public.is_club_admin(v_s.club_id), false)) then
    raise exception 'Only whoever marked it can undo it' using errcode = '42501';
  end if;
  delete from public.event_settlements where id = v_s.id;
end;
$$;

-- ------------------------------------------------------------------------------- privileges

revoke all on function public.expense_member(uuid, uuid) from public, anon, authenticated;
revoke all on function public.save_event_expense(uuid, uuid, text, integer, uuid, jsonb) from public, anon;
revoke all on function public.delete_event_expense(uuid) from public, anon;
revoke all on function public.record_event_settlement(uuid, uuid, uuid, integer) from public, anon;
revoke all on function public.delete_event_settlement(uuid) from public, anon;
grant execute on function public.save_event_expense(uuid, uuid, text, integer, uuid, jsonb) to authenticated;
grant execute on function public.delete_event_expense(uuid) to authenticated;
grant execute on function public.record_event_settlement(uuid, uuid, uuid, integer) to authenticated;
grant execute on function public.delete_event_settlement(uuid) to authenticated;
