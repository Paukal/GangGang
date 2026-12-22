-- Chat notifications, upgraded.
--
-- * Opening a chat marks its notifications read (mentions, replies, reactions, polls…) and
--   cancels phone pushes for it that haven't gone out yet.
-- * Everything from one chat shares one phone notification (tag "chat:<channel>"), and each
--   carries the chat's name and unread count so the phone can merge 3+ chats into one summary.
-- * Chat pushes and calls leave the queue first.

alter table public.notification_deliveries
  add column group_count int check (group_count between 0 and 100000),
  add column group_label text check (char_length(group_label) <= 120);

-- The chat a notification link points to ("/chat/<slug>…"), or null.
create function public.chat_channel_for_url(p_club_id uuid, p_url text)
returns public.chat_channels
language sql
stable
security definer
set search_path = ''
as $$
  select c.* from public.chat_channels c
   where c.club_id = p_club_id
     and c.slug = substring(p_url from '^/chat/([^/?#]+)')
   limit 1;
$$;

-- Unread messages from others in a chat, up to 100.
create function public.chat_unread_for(p_channel_id uuid, p_user_id uuid)
returns int
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::int from (
    select 1 from public.chat_messages x
     where x.channel_id = p_channel_id and x.kind = 'user' and x.deleted_at is null
       and x.sender_id is distinct from p_user_id
       and x.created_at > coalesce((select rs.last_read_at from public.chat_read_states rs
                                     where rs.channel_id = p_channel_id and rs.user_id = p_user_id),
                                   '-infinity')
     limit 100) c;
$$;

-- The 4 unread messages before p_latest from others in a chat, oldest first, one per line
-- ("Tomas: on my way"; just the text in a private chat). The push adds p_latest as line 5.
create function public.chat_unread_lines(p_channel_id uuid, p_user_id uuid, p_direct boolean, p_latest uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select string_agg(line, E'\n' order by created_at)
    from (select x.created_at,
                 case when p_direct then left(public.message_preview(x), 120)
                      else coalesce(public.member_short_name(x.sender_id), 'Someone') || ': '
                           || left(public.message_preview(x), 120) end as line
            from public.chat_messages x
           where x.channel_id = p_channel_id and x.kind = 'user' and x.deleted_at is null
             and x.sender_id is distinct from p_user_id and x.id <> p_latest
             and x.created_at > coalesce((select rs.last_read_at from public.chat_read_states rs
                                           where rs.channel_id = p_channel_id and rs.user_id = p_user_id),
                                         '-infinity')
           order by x.created_at desc
           limit 4) t;
$$;

-- Notifications about a chat (mentions, replies, reactions, polls) join that chat's phone
-- notification. Calls keep their own (the ringing screen relies on it).
create or replace function public.notifications_enqueue_push()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_channel public.chat_channels;
begin
  if public.wants_push(new.user_id, new.category) then
    if new.category <> 'call' and new.url like '/chat/%' then
      v_channel := public.chat_channel_for_url(new.club_id, new.url);
    end if;
    insert into public.notification_deliveries (club_id, user_id, notification_id, collapse_key, title, body,
                                                url, group_count, group_label)
    values (new.club_id, new.user_id, new.id,
            case when v_channel.id is not null then 'chat:' || replace(v_channel.id::text, '-', '')
                 else new.category end,
            new.title, new.body, new.url,
            case when v_channel.id is not null
                 then greatest(public.chat_unread_for(v_channel.id, new.user_id), 1) end,
            case when v_channel.id is null then null
                 when v_channel.kind = 'direct' then (
                   select public.member_short_name(m.user_id) from public.chat_channel_members m
                    where m.channel_id = v_channel.id and m.user_id <> new.user_id limit 1)
                 else v_channel.name end)
    on conflict do nothing;
  end if;
  return new;
end;
$$;

create or replace function public.chat_enqueue_push()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
declare
  v_channel public.chat_channels;
  v_sender  text;
begin
  if new.kind <> 'user' then
    return new;
  end if;
  -- "I'm out" / "I'm free" posts: everyone already gets the spontaneous push.
  if coalesce(current_setting('gg.out_status', true), '') = 'on' then
    return new;
  end if;
  select * into v_channel from public.chat_channels where id = new.channel_id;
  if v_channel.kind = 'announcements' then
    return new;
  end if;
  v_sender := coalesce(public.member_short_name(new.sender_id), 'Someone');

  -- One notification per chat (same tag): with more unread it says how many, and shows
  -- who wrote the latest one.
  insert into public.notification_deliveries (club_id, user_id, chat_message_id, collapse_key, title, body, url,
                                              group_count, group_label)
  select new.club_id, r.user_id, new.id, 'chat:' || replace(new.channel_id::text, '-', ''),
         case
           when r.unread > 1 and v_channel.kind = 'direct' then
             v_sender || ' · ' || public.count_label(r.unread) || ' new messages'
           when r.unread > 1 then
             v_channel.name || ' · ' || public.count_label(r.unread) || ' new messages'
           when v_channel.kind = 'direct' then v_sender || ' wrote you'
           else v_sender || ' wrote in ' || v_channel.name
         end,
         -- Several unread: the last 5, one per line (the phone's down arrow shows them all).
         case when r.unread > 1 then left(
                coalesce(public.chat_unread_lines(new.channel_id, r.user_id, v_channel.kind = 'direct', new.id)
                         || E'\n', '')
                || case when v_channel.kind = 'direct' then left(public.message_preview(new), 120)
                        else v_sender || ': ' || left(public.message_preview(new), 120) end, 650)
              else left(public.message_preview(new), 200) end,
         '/chat/' || v_channel.slug,
         greatest(r.unread, 1)::int,
         case when v_channel.kind = 'direct' then v_sender else v_channel.name end
  from (
    select m.user_id,
           (select count(*) from (
              select 1 from public.chat_messages x
               where x.channel_id = new.channel_id and x.kind = 'user' and x.deleted_at is null
                 and x.sender_id is distinct from m.user_id
                 and x.created_at > coalesce((select rs.last_read_at from public.chat_read_states rs
                                               where rs.channel_id = new.channel_id
                                                 and rs.user_id = m.user_id), '-infinity')
               limit 100) c) as unread
      from public.club_members m
     where m.club_id = new.club_id and m.status = 'active'
       and m.user_id = any (public.channel_audience(new.channel_id))
       and m.user_id is distinct from new.sender_id
       and not (m.user_id = any (new.mentions))
       -- Replied-to person: gets "X replied to you" from send_message instead.
       and m.user_id is distinct from (select rm.sender_id from public.chat_messages rm where rm.id = new.reply_to)
       and public.wants_push(m.user_id, 'chat_message')
       and not exists (select 1 from public.chat_channel_members cm
                       where cm.channel_id = new.channel_id and cm.user_id = m.user_id and cm.muted)
       and not exists (select 1 from public.chat_read_states rs
                       where rs.channel_id = new.channel_id and rs.user_id = m.user_id
                         and rs.last_read_at >= now() - interval '30 seconds')
  ) r
  on conflict do nothing;
  return new;
end;
$$;

-- Reading a chat also clears its notifications.
create or replace function public.mark_channel_read(p_channel_id uuid, p_at timestamptz default now())
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_at   timestamptz := least(coalesce(p_at, now()), now());
  v_slug text;
begin
  if not coalesce(public.can_see_channel(p_channel_id), false) then
    raise exception 'Channel not found' using errcode = '42501';
  end if;
  insert into public.chat_read_states (channel_id, user_id, last_read_at)
  values (p_channel_id, v_uid, v_at)
  on conflict (channel_id, user_id) do update
    set last_read_at = greatest(public.chat_read_states.last_read_at, excluded.last_read_at),
        marked_unread = false;

  select slug into v_slug from public.chat_channels where id = p_channel_id;
  update public.notifications n set read_at = now()
   where n.user_id = v_uid and n.read_at is null and n.created_at <= v_at
     and n.url ~ ('^/chat/' || regexp_replace(v_slug, '([^a-zA-Z0-9_-])', '\\\1', 'g') || '($|[/?#])');
  -- Pushes for this chat that haven't left yet (queued, or held for quiet hours).
  update public.notification_deliveries d set status = 'skipped', last_error = 'read in the app'
   where d.user_id = v_uid and d.status in ('pending', 'held') and d.created_at <= v_at
     and d.collapse_key = 'chat:' || replace(p_channel_id::text, '-', '');
end;
$$;

-- Chats and calls first, then the rest, oldest first.
create or replace function public.claim_push_deliveries(p_secret text, p_limit integer default 100)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  perform public.check_dispatch_secret(p_secret);
  update public.notification_deliveries d
     set status = 'skipped', last_error = 'no subscriptions'
   where d.status in ('pending', 'sending') and d.next_attempt_at <= now()
     and not exists (select 1 from public.push_subscriptions s where s.user_id = d.user_id);
  select coalesce(array_agg(id), '{}') into v_ids from (
    select id from public.notification_deliveries
     where status in ('pending', 'sending') and next_attempt_at <= now()
     order by (collapse_key like 'chat:%' or collapse_key = 'call') desc, created_at
     limit least(greatest(coalesce(p_limit, 100), 1), 500)
     for update skip locked) x;
  update public.notification_deliveries
     set status = 'sending', attempts = attempts + 1, next_attempt_at = now() + interval '5 minutes'
   where id = any (v_ids);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', d.id, 'title', d.title, 'body', d.body, 'url', d.url, 'collapse_key', d.collapse_key,
      'badge', public.badge_count(d.user_id),
      'group_count', d.group_count, 'group_label', d.group_label,
      'actions', public.push_actions_for(d),
      'subscriptions', (select coalesce(jsonb_agg(jsonb_build_object(
                           'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)), '[]')
                        from public.push_subscriptions s where s.user_id = d.user_id))
      order by (d.collapse_key like 'chat:%' or d.collapse_key = 'call') desc, d.created_at)
    from public.notification_deliveries d where d.id = any (v_ids)), '[]');
end;
$$;

revoke all on function public.chat_channel_for_url(uuid, text) from public, anon, authenticated;
revoke all on function public.chat_unread_for(uuid, uuid) from public, anon, authenticated;
revoke all on function public.chat_unread_lines(uuid, uuid, boolean, uuid) from public, anon, authenticated;
revoke all on function public.notifications_enqueue_push() from public, anon, authenticated;
revoke all on function public.chat_enqueue_push() from public, anon, authenticated;
revoke all on function public.claim_push_deliveries(text, integer) from public, anon, authenticated;
revoke all on function public.mark_channel_read(uuid, timestamptz) from public, anon;
grant execute on function public.mark_channel_read(uuid, timestamptz) to authenticated;

-- Quiet hours: mentions may still come through. They now share their chat's tag, so look at
-- the notification's category instead of the tag.
create or replace function public.notification_deliveries_quiet()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'pending'
     and coalesce(new.collapse_key, '') not in ('test', 'digest')
     and public.in_quiet_hours(new.user_id)
     and not (exists (select 1 from public.notifications n
                       where n.id = new.notification_id and n.category = 'mention')
              and coalesce((select s.quiet_mentions from public.push_settings s
                            where s.user_id = new.user_id), true)) then
    new.status := 'held';
  end if;
  return new;
end;
$$;
revoke all on function public.notification_deliveries_quiet() from public, anon, authenticated;
