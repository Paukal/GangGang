-- Keep the existing ledger, settings, notification formatting and validation. Only
-- the guarded entry points below may invoke the original write implementations.
create schema fund_private;
revoke all on schema fund_private from public, anon, authenticated;
alter function public.report_fund_payment(uuid, integer, date, text) set schema fund_private;
alter function public.add_fund_entry(uuid, text, uuid, integer, date, text, text) set schema fund_private;
alter function public.set_fund_settings(uuid, text, text, integer) set schema fund_private;
alter function public.review_fund_entry(uuid, boolean) set schema fund_private;

-- A deleted entry must stay deleted on a delayed retry. The receipt deliberately
-- has no FK to fund_entries and retains no cleartext notes, paths or bank data.
create table fund_private.requests (
  user_id uuid not null references public.profiles(id) on delete cascade,
  request_id uuid not null,
  input_digest bytea not null,
  entry_id uuid not null,
  primary key (user_id, request_id)
);
alter table fund_private.requests enable row level security;
revoke all on fund_private.requests from public, anon, authenticated;

-- Hold authorization through the write. A pending removal / demotion that wins
-- the lock is visible when PostgreSQL rechecks the row at READ COMMITTED.
create function fund_private.lock_member(p_club_id uuid, p_admin boolean)
returns boolean language plpgsql set search_path = '' as $$
declare
  v_admin boolean;
begin
  select m.role = 'admin' and m.status = 'active' into v_admin
    from public.club_members m
   where m.club_id = p_club_id and m.user_id = auth.uid() and m.status in ('active', 'paused')
   for share;
  if not found or (p_admin and not v_admin) then
    raise exception 'Current club membership and permission required' using errcode = '42501';
  end if;
  return v_admin;
end;
$$;

create function fund_private.replay(p_request_id uuid, p_digest bytea)
returns uuid language plpgsql set search_path = '' as $$
declare
  v_request fund_private.requests;
begin
  if p_request_id is null then
    raise exception 'Update the app before saving a fund entry' using errcode = 'P0001';
  end if;
  -- Serialize all requests by this caller. This also protects the five-pending
  -- limit when two distinct submissions race for the final slot.
  perform pg_advisory_xact_lock(hashtextextended('fund request:' || auth.uid()::text, 0));
  select * into v_request from fund_private.requests
   where user_id = auth.uid() and request_id = p_request_id;
  if found and v_request.input_digest is distinct from p_digest then
    raise exception 'Fund request already used for different details' using errcode = 'P0001';
  end if;
  return v_request.entry_id;
end;
$$;

create function public.report_fund_payment(
  p_club_id uuid, p_amount_cents integer, p_period date, p_note text, p_request_id uuid default null
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_digest bytea := extensions.digest(jsonb_build_array(
    'report', p_club_id, p_amount_cents, p_period, p_note)::text, 'sha256');
begin
  perform fund_private.lock_member(p_club_id, false);
  v_id := fund_private.replay(p_request_id, v_digest);
  if v_id is not null then return v_id; end if;
  v_id := fund_private.report_fund_payment(p_club_id, p_amount_cents, p_period, p_note);
  insert into fund_private.requests (user_id, request_id, input_digest, entry_id)
    values (auth.uid(), p_request_id, v_digest, v_id);
  return v_id;
end;
$$;

-- Attachment and queue insertion take the same per-path lock. A cleanup job
-- already handed to Storage cannot be cancelled by attaching its file.
-- A delayed worker may still be removing an object after another worker has
-- acknowledged the same queue item. Never let a new entry reuse that name.
-- Only a digest is retained. Clients already choose a fresh UUID per upload.
create table fund_private.retired_receipts (path_digest bytea primary key);
alter table fund_private.retired_receipts enable row level security;
revoke all on fund_private.retired_receipts from public, anon, authenticated;

create function fund_private.receipt_retired(p_path text)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from fund_private.retired_receipts where path_digest = extensions.digest(p_path, 'sha256')
  );
$$;

create function fund_private.lock_receipt(p_path text)
returns void language sql set search_path = '' as $$
  select pg_advisory_xact_lock(hashtextextended('fund receipt:' || p_path, 0));
$$;

create function public.add_fund_entry(
  p_club_id uuid, p_kind text, p_user_id uuid, p_amount_cents integer, p_period date,
  p_note text, p_receipt_path text, p_request_id uuid default null
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_receipt_exists boolean;
  v_receipt_owner text;
  v_digest bytea := extensions.digest(jsonb_build_array(
    'add', p_club_id, p_kind, p_user_id, p_amount_cents, p_period, p_note, p_receipt_path)::text, 'sha256');
begin
  perform fund_private.lock_member(p_club_id, true);
  v_id := fund_private.replay(p_request_id, v_digest);
  if v_id is not null then return v_id; end if;
  if p_kind = 'contribution' then
    perform 1 from public.club_members
     where club_id = p_club_id and user_id = p_user_id and status in ('active', 'paused') for share;
    if not found then
      raise exception 'Pick who paid' using errcode = 'P0001';
    end if;
  end if;
  if p_receipt_path is not null then
    perform fund_private.lock_receipt(p_receipt_path);
    -- One snapshot for presence and ownership, including concurrent uploads.
    select true, o.owner_id into v_receipt_exists, v_receipt_owner
      from storage.objects o where o.bucket_id = 'fund-receipts' and o.name = p_receipt_path;
    if split_part(p_receipt_path, '/', 1) <> p_club_id::text
       or (v_receipt_exists and v_receipt_owner is distinct from auth.uid()::text) then
      raise exception 'Bad receipt' using errcode = 'P0001';
    end if;
    if fund_private.receipt_retired(p_receipt_path) or not coalesce(v_receipt_exists, false) or exists (
      select 1 from public.storage_cleanup where bucket = 'fund-receipts' and name = p_receipt_path
    ) then
      -- Replay already ran under the caller lock: this request has never
      -- committed. The client can safely upload a fresh path with the same ID.
      raise exception 'Receipt expired. Upload it again.' using errcode = 'P7503';
    end if;
  end if;
  v_id := fund_private.add_fund_entry(p_club_id, p_kind, p_user_id, p_amount_cents, p_period,
                                      p_note, p_receipt_path);
  insert into fund_private.requests (user_id, request_id, input_digest, entry_id)
    values (auth.uid(), p_request_id, v_digest, v_id);
  return v_id;
end;
$$;

-- The standard updated_at trigger uses transaction start time. A version
-- must advance even for two writes within one transaction or after a lock wait.
create function fund_private.version_settings()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := greatest(clock_timestamp(), old.updated_at + interval '1 microsecond');
  return new;
end;
$$;
drop trigger fund_settings_updated_at on public.fund_settings;
create trigger fund_settings_updated_at before update on public.fund_settings
  for each row execute function fund_private.version_settings();

create function public.set_fund_settings(
  p_club_id uuid, p_iban text, p_recipient text, p_monthly_cents integer,
  p_expected_updated_at timestamptz default null
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_row public.fund_settings;
begin
  perform fund_private.lock_member(p_club_id, true);
  -- An initial configuration has no row to lock. Serialize that case too.
  perform pg_advisory_xact_lock(hashtextextended('fund settings:' || p_club_id::text, 0));
  select * into v_row from public.fund_settings where club_id = p_club_id for update;
  if found and v_row.iban is not distinct from nullif(upper(regexp_replace(p_iban, '\s', '', 'g')), '')
       and v_row.recipient is not distinct from nullif(btrim(p_recipient), '')
       and v_row.monthly_cents is not distinct from p_monthly_cents then
    -- A lost acknowledgement followed by an identical save is already satisfied.
    return;
  end if;
  if v_row.updated_at is distinct from p_expected_updated_at then
    raise exception 'Fund settings changed. Reload and review them before saving.' using errcode = 'P7502';
  end if;
  perform fund_private.set_fund_settings(p_club_id, p_iban, p_recipient, p_monthly_cents);
end;
$$;

create function public.review_fund_entry(p_entry_id uuid, p_confirm boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_club_id uuid;
begin
  select club_id into v_club_id from public.fund_entries where id = p_entry_id for update;
  perform fund_private.lock_member(v_club_id, true);
  perform fund_private.review_fund_entry(p_entry_id, p_confirm);
end;
$$;

create or replace function public.delete_fund_entry(p_entry_id uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_entry public.fund_entries;
  v_admin boolean;
begin
  select * into v_entry from public.fund_entries where id = p_entry_id for update;
  if not found then return null; end if;
  v_admin := fund_private.lock_member(v_entry.club_id, false);
  delete from public.fund_entries
   where id = v_entry.id and (v_admin or (user_id = auth.uid() and status = 'pending'));
  if not found then
    raise exception 'You can''t remove this entry' using errcode = '42501';
  end if;
  -- Older clients must never attempt a second, uncoordinated Storage delete.
  return null;
end;
$$;

-- Transition pending contributions before ON DELETE SET NULL anonymizes the
-- historical ledger. A confirmed payment remains part of the lifetime balance.
create function fund_private.close_pending_reports()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.fund_entries set status = 'rejected'
   where user_id = old.id and kind = 'contribution' and status = 'pending';
  return old;
end;
$$;
create trigger close_pending_fund_reports before delete on public.profiles
  for each row execute function fund_private.close_pending_reports();

-- One database snapshot, independent of the PostgREST history page limit.
create function public.fund_snapshot(p_club_id uuid, p_period date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_club_member(p_club_id) then
    raise exception 'Only club members can do this' using errcode = '42501';
  end if;
  return (
    select jsonb_build_object(
      'paid_in_cents', coalesce(sum(e.amount_cents) filter (
        where e.kind = 'contribution' and e.status = 'confirmed'), 0),
      'spent_cents', coalesce(sum(e.amount_cents) filter (
        where e.kind = 'expense' and e.status = 'confirmed'), 0),
      'pending_cents', coalesce(sum(e.amount_cents) filter (
        where e.kind = 'contribution' and e.status = 'pending'), 0),
      'month_entries', coalesce(jsonb_agg(e order by e.created_at desc, e.id desc) filter (
        where e.period = date_trunc('month', p_period)::date
           or (e.kind = 'contribution' and e.status = 'pending')), '[]'::jsonb)
    ) from public.fund_entries e where e.club_id = p_club_id
  );
end;
$$;

-- A legacy client could store any length of text in receipt_path. A hash index
-- avoids the btree size limit for those existing values.
create index fund_entries_receipt_idx on public.fund_entries using hash (receipt_path)
  where receipt_path is not null;

drop policy "fund receipts: admins delete" on storage.objects;
create or replace function public.can_access_fund_receipt(p_name text, p_write boolean)
returns boolean language plpgsql stable security definer set search_path = '' as $$
begin
  if p_write then
    return exists (
      select 1 from public.club_members m
       where m.user_id = auth.uid() and m.role = 'admin' and m.status = 'active'
         and m.club_id::text = split_part(p_name, '/', 1) and p_name like '%/_%'
         and not fund_private.receipt_retired(p_name)
         and not exists (select 1 from public.fund_entries e where e.receipt_path = p_name)
    );
  end if;
  return exists (
    select 1 from public.fund_entries e
     where e.receipt_path = p_name and e.club_id::text = split_part(p_name, '/', 1)
       and public.is_club_member(e.club_id)
  );
end;
$$;

create function fund_private.guard_cleanup()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform fund_private.lock_receipt(new.name);
  if exists (select 1 from public.fund_entries where receipt_path = new.name) then
    return null;
  end if;
  insert into fund_private.retired_receipts (path_digest)
    values (extensions.digest(new.name, 'sha256')) on conflict do nothing;
  return new;
end;
$$;
create trigger storage_cleanup_guard_fund_receipts before insert on public.storage_cleanup
  for each row when (new.bucket = 'fund-receipts') execute function fund_private.guard_cleanup();

-- Include club cascades. Skip dangling legacy references to files never
-- uploaded. Queue a shared file only when the last reference is removed.
create function fund_private.queue_deleted_receipts()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.storage_cleanup (bucket, name)
    select distinct o.bucket_id, o.name
      from deleted_entries e join storage.objects o on o.name = e.receipt_path
     where o.bucket_id = 'fund-receipts'
     order by 1, 2
    on conflict do nothing;
  if found then perform public.kick_push_dispatch(); end if;
  return null;
end;
$$;
create trigger queue_deleted_fund_receipts after delete on public.fund_entries
  referencing old table as deleted_entries for each statement
  execute function fund_private.queue_deleted_receipts();

-- Collect abandoned uploads, including orphans predating this migration.
-- The legacy completion RPC annotates every outstanding job when one batch
-- fails. Such unrelated errors must not postpone a fund receipt's retry cycle.
-- For fund receipts updated_at is the retry clock: claims and rearming advance
-- it; error-only annotations do not. Other cleanup buckets keep their behavior.
drop trigger storage_cleanup_updated_at on public.storage_cleanup;
create trigger storage_cleanup_updated_at before update on public.storage_cleanup
  for each row when (new.bucket <> 'fund-receipts' or old.attempts is distinct from new.attempts)
  execute function public.set_updated_at();

alter function public.run_cleanup() set schema fund_private;
create function public.run_cleanup()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_result jsonb := fund_private.run_cleanup();
  v_count int;
begin
  insert into public.storage_cleanup (bucket, name)
    select o.bucket_id, o.name from storage.objects o
     where o.bucket_id = 'fund-receipts' and o.created_at < now() - interval '1 day'
       and not exists (select 1 from public.fund_entries e where e.receipt_path = o.name)
     order by o.name
    -- A prolonged Storage outage must not strand an orphan at the worker's
    -- per-batch retry cap. Wait a day before another bounded retry cycle.
    -- The retired-path tombstone remains, including for delayed workers.
    on conflict (bucket, name) do update set attempts = 0, last_error = null
      where storage_cleanup.attempts >= 10
        and storage_cleanup.updated_at < now() - interval '1 day';
  get diagnostics v_count = row_count;
  if v_count > 0 then perform public.kick_push_dispatch(); end if;
  return v_result || jsonb_build_object('fund_receipts', v_count);
end;
$$;

revoke all on all functions in schema fund_private from public, anon, authenticated;
revoke all on function public.run_cleanup() from public, anon, authenticated;
revoke all on function public.report_fund_payment(uuid, integer, date, text, uuid),
  public.add_fund_entry(uuid, text, uuid, integer, date, text, text, uuid),
  public.review_fund_entry(uuid, boolean), public.set_fund_settings(uuid, text, text, integer, timestamptz),
  public.fund_snapshot(uuid, date) from public, anon;
grant execute on function public.report_fund_payment(uuid, integer, date, text, uuid),
  public.add_fund_entry(uuid, text, uuid, integer, date, text, text, uuid),
  public.review_fund_entry(uuid, boolean), public.set_fund_settings(uuid, text, text, integer, timestamptz),
  public.fund_snapshot(uuid, date) to authenticated;
