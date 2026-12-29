-- Club fund: an admin-only list of every member with their starter's fee and how much they've
-- paid in. "Paid" comes from confirmed fund payments; the admin can add a correction on top
-- (e.g. money paid before the app had a fund). Both the fee and the correction are records:
-- they don't change the fund total, which still comes from fund_entries.
-- Opening the payment link is remembered only as a reminder hint ("opened the link, no
-- payment reported"); a tap is never counted as money.

create table public.fund_members (
  club_id          uuid not null references public.clubs (id) on delete cascade,
  user_id          uuid not null references auth.users (id) on delete cascade,
  starter_fee_cents integer check (starter_fee_cents between 0 and 10000000),
  adjustment_cents integer not null default 0 check (adjustment_cents between -10000000 and 10000000),
  link_opened_at   timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  primary key (club_id, user_id)
);

alter table public.fund_members enable row level security;
create policy "admins read" on public.fund_members
  for select to authenticated using (public.is_club_admin(club_id));
-- No direct writes: set_fund_member (admins) and fund_link_opened (members) do them.
grant select on public.fund_members to authenticated;

create trigger fund_members_updated_at before update on public.fund_members
  for each row execute function public.set_updated_at();

/** Admin: set someone's starter's fee (null = not paid) and correction. */
create or replace function public.set_fund_member(
  p_club_id uuid, p_user_id uuid, p_starter_fee_cents integer, p_adjustment_cents integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not coalesce(public.is_club_admin(p_club_id), false) then
    raise exception 'Only admins can change the fund list' using errcode = '42501';
  end if;
  if not exists (select 1 from public.club_members m where m.club_id = p_club_id and m.user_id = p_user_id) then
    raise exception 'That person isn''t in the club' using errcode = 'P0001';
  end if;
  if p_starter_fee_cents is not null and (p_starter_fee_cents < 0 or p_starter_fee_cents > 10000000) then
    raise exception 'Enter a starter''s fee up to €100,000' using errcode = 'P0001';
  end if;
  if coalesce(p_adjustment_cents, 0) not between -10000000 and 10000000 then
    raise exception 'Enter a correction up to €100,000' using errcode = 'P0001';
  end if;
  insert into public.fund_members (club_id, user_id, starter_fee_cents, adjustment_cents)
  values (p_club_id, p_user_id, p_starter_fee_cents, coalesce(p_adjustment_cents, 0))
  on conflict (club_id, user_id) do update
    set starter_fee_cents = excluded.starter_fee_cents, adjustment_cents = excluded.adjustment_cents;
end;
$$;

/** A member opened the fund's payment link (reminder hint only). */
create or replace function public.fund_link_opened(p_club_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if not exists (select 1 from public.club_members m
                  where m.club_id = p_club_id and m.user_id = v_uid and m.status in ('active', 'paused')) then
    raise exception 'Only club members can pay into the fund' using errcode = '42501';
  end if;
  insert into public.fund_members (club_id, user_id, link_opened_at)
  values (p_club_id, v_uid, now())
  on conflict (club_id, user_id) do update set link_opened_at = excluded.link_opened_at;
end;
$$;

/** Admin: every active or paused member with their fee, payments and correction. */
create or replace function public.fund_member_summary(p_club_id uuid)
returns table (
  user_id uuid,
  starter_fee_cents integer,
  paid_cents bigint,
  adjustment_cents integer,
  last_paid_at timestamptz,
  link_opened_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if not coalesce(public.is_club_admin(p_club_id), false) then
    raise exception 'Only admins can see the fund list' using errcode = '42501';
  end if;
  return query
  select m.user_id,
         f.starter_fee_cents,
         coalesce(p.paid, 0)::bigint,
         coalesce(f.adjustment_cents, 0),
         p.last_at,
         f.link_opened_at
    from public.club_members m
    left join public.fund_members f on f.club_id = m.club_id and f.user_id = m.user_id
    left join lateral (
      select sum(e.amount_cents) as paid, max(coalesce(e.confirmed_at, e.created_at)) as last_at
        from public.fund_entries e
       where e.club_id = m.club_id and e.user_id = m.user_id
         and e.kind = 'contribution' and e.status = 'confirmed'
    ) p on true
   where m.club_id = p_club_id and m.status in ('active', 'paused');
end;
$$;

revoke all on function public.set_fund_member(uuid, uuid, integer, integer) from public, anon;
revoke all on function public.fund_link_opened(uuid) from public, anon;
revoke all on function public.fund_member_summary(uuid) from public, anon;
grant execute on function public.set_fund_member(uuid, uuid, integer, integer) to authenticated;
grant execute on function public.fund_link_opened(uuid) to authenticated;
grant execute on function public.fund_member_summary(uuid) to authenticated;
