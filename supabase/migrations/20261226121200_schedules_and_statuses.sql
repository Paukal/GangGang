-- A schedule can be created at most 30 days ahead. Reserve its request ID
-- independently of the mutable row, including when a worker clears the envelope.
create table chat_private.schedule_receipts (
  sender_id uuid not null references auth.users(id) on delete cascade,
  client_id uuid not null,
  expires_at timestamptz not null default (now() + interval '31 days'),
  primary key (sender_id, client_id)
);
create index schedule_receipts_expiry on chat_private.schedule_receipts(expires_at);
alter table chat_private.schedule_receipts enable row level security;
revoke all on chat_private.schedule_receipts from public, anon, authenticated;

do $$ begin
lock table public.chat_scheduled_messages in share row exclusive mode;
insert into chat_private.schedule_receipts(sender_id, client_id)
select user_id, sealed_client_id from public.chat_scheduled_messages where sealed_client_id is not null;
end $$;

-- Matching retries of a pending request return its existing ID before INSERT.
-- On replacement, failure here also rolls back the deletion of the previous row.
create function chat_private.reserve_schedule()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into chat_private.schedule_receipts(sender_id, client_id)
    values (new.user_id, new.sealed_client_id) on conflict do nothing;
  if not found then
    raise exception 'Schedule changed. Check the chat before trying again.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke all on function chat_private.reserve_schedule() from public, anon, authenticated;
create trigger reserve_schedule before insert on public.chat_scheduled_messages
  for each row when (new.sealed_client_id is not null) execute function chat_private.reserve_schedule();

create or replace function public.cancel_scheduled_message(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('chat schedule ' || auth.uid()::text, 0));
  delete from public.chat_scheduled_messages
   where id = p_id and user_id = auth.uid() and status in ('pending', 'failed');
  if not found then
    raise exception 'Scheduled message not found' using errcode = 'P0001';
  end if;
end;
$$;

-- Only an explicit End opens an Undo window. Starting the next status consumes
-- that window, even if the replacement was itself ended in the same transaction.
create table chat_private.status_undo (
  club_id uuid not null,
  user_id uuid not null,
  status_id uuid not null references public.out_statuses(id) on delete cascade,
  primary key (club_id, user_id)
);
alter table chat_private.status_undo enable row level security;
revoke all on chat_private.status_undo from public, anon, authenticated;
do $$ begin
lock table public.out_statuses in share row exclusive mode;
with ranked as (
  select id, row_number() over (partition by club_id, user_id order by created_at desc, id desc) as n
  from public.out_statuses
)
update public.out_statuses s set ended_at = least(now(), s.until)
  from ranked r where s.id = r.id and s.ended_at is null and (r.n > 1 or s.until <= now());
create unique index out_one_open_per_member on public.out_statuses(club_id,user_id) where ended_at is null;
end $$;

-- Keep the existing photo validation, optional chat mirror, and push throttle.
alter function public.start_out(uuid,text,text,integer,jsonb,smallint,smallint,boolean) set schema chat_private;
revoke all on function chat_private.start_out(uuid,text,text,integer,jsonb,smallint,smallint,boolean)
  from public, anon, authenticated;
create function public.start_out(
  p_club_id uuid, p_mode text, p_note text, p_minutes integer,
  p_photo jsonb default null, p_tipsy smallint default null, p_hype smallint default null,
  p_mirror boolean default true
)
returns public.out_statuses language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
begin
  perform pg_advisory_xact_lock(hashtextextended('club status ' || p_club_id::text || ':' || v_uid::text,0));
  perform 1 from public.club_members where club_id=p_club_id and user_id=v_uid and status='active' for share;
  if not found then
    raise exception 'Not a member of this club' using errcode = '42501';
  end if;
  delete from chat_private.status_undo where club_id=p_club_id and user_id=v_uid;
  update public.out_statuses set ended_at=until
    where club_id=p_club_id and user_id=v_uid and ended_at is null and until <= now();
  return chat_private.start_out(p_club_id,p_mode,p_note,p_minutes,p_photo,p_tipsy,p_hype,p_mirror);
end;
$$;
revoke all on function public.start_out(uuid,text,text,integer,jsonb,smallint,smallint,boolean) from public, anon;
grant execute on function public.start_out(uuid,text,text,integer,jsonb,smallint,smallint,boolean) to authenticated;

create or replace function public.end_out(p_status_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_club uuid;
begin
  select club_id into v_club from public.out_statuses where id=p_status_id and user_id=v_uid;
  -- Always let the owner stop sharing, including after a membership change.
  perform pg_advisory_xact_lock(hashtextextended('club status ' || v_club::text || ':' || v_uid::text,0));
  update public.out_statuses set ended_at=now()
    where id=p_status_id and user_id=v_uid and ended_at is null;
  if not found then
    raise exception 'Status not found' using errcode='42501';
  end if;
  insert into chat_private.status_undo values(v_club,v_uid,p_status_id)
    on conflict (club_id,user_id) do update set status_id=excluded.status_id;
end;
$$;

create or replace function public.reopen_out(p_status_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_club uuid;
begin
  select club_id into v_club from public.out_statuses where id=p_status_id and user_id=v_uid;
  perform pg_advisory_xact_lock(hashtextextended('club status ' || v_club::text || ':' || v_uid::text,0));
  perform 1 from public.club_members where club_id=v_club and user_id=v_uid and status='active' for share;
  if found then
    delete from chat_private.status_undo where club_id=v_club and user_id=v_uid and status_id=p_status_id;
    if found then
      update public.out_statuses set ended_at=null where id=p_status_id
        and ended_at > now() - interval '5 minutes' and until > now();
      if found then return; end if;
    end if;
  end if;
  raise exception 'It can''t be brought back any more' using errcode='P0001';
end;
$$;

create or replace function chat_private.cleanup_delivery_claims()
returns void language sql set search_path = '' as $$
  update chat_private.delivery_claims set response = null
    where response is not null and created_at <= now() - interval '5 minutes';
  delete from chat_private.delivery_claims where created_at <= now() - interval '30 days';
  delete from chat_private.schedule_receipts where expires_at <= now();
  delete from chat_private.status_undo u using public.out_statuses s
    where s.id=u.status_id and s.ended_at <= now() - interval '5 minutes';
$$;
