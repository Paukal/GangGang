-- Runs as the notification's owner (see run_push_action).
create or replace function public.dismiss_delivery(p_delivery_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_d    public.notification_deliveries;
  v_chat text;
begin
  select * into v_d from public.notification_deliveries where id = p_delivery_id and user_id = v_uid;
  if v_d.id is null then
    return;
  end if;
  v_chat := substring(v_d.url from '^(/chat/[^/?#]+)');
  if v_d.collapse_key like 'chat:%' and v_chat is not null then
    -- A claim can contain multiple deliveries from the same chat. Use the
    -- queued delivery's own timestamp, even if a newer push went out first.
    update public.notifications set read_at = now()
     where user_id = v_uid and read_at is null and created_at <= v_d.created_at
       and (url = v_chat or url like v_chat || '?%' or url like v_chat || '/%' or url like v_chat || '#%');
  elsif v_d.notification_id is not null then
    update public.notifications set read_at = now()
     where id = v_d.notification_id and user_id = v_uid and read_at is null;
  end if;
end;
$$;

create or replace function public.run_push_action(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
declare
  v_t   public.push_action_tokens;
  v_msg public.chat_messages;
  v_old text[];
begin
  select * into v_t from public.push_action_tokens
   where token_hash = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex')
     and expires_at > now();
  if v_t.token_hash is null then
    raise exception 'This button has expired' using errcode = 'P0001';
  end if;
  if v_t.action = 'dismiss' then
    -- Claim the token before applying the action. The claim rolls back on error.
    update public.push_action_tokens set used_at = now()
     where token_hash = v_t.token_hash and used_at is null;
    if not found then
      raise exception 'This button has expired' using errcode = 'P0001';
    end if;
  end if;
  v_old := public.act_as_user(v_t.user_id);
  begin
    case v_t.action
      when 'going' then perform public.set_rsvp(v_t.target_id, 'attending');
      when 'not_going' then perform public.set_rsvp(v_t.target_id, 'not_attending');
      when 'react' then perform public.set_reaction(v_t.target_id, '👍');
      when 'read' then
        select * into v_msg from public.chat_messages where id = v_t.target_id;
        if v_msg.id is not null then
          perform public.mark_channel_read(v_msg.channel_id, v_msg.created_at);
        end if;
      when 'repeat_week' then perform public.repeat_last_week(v_t.target_id);
      when 'coming' then perform public.respond_out(v_t.target_id, 'coming');
      when 'cant' then perform public.respond_out(v_t.target_id, 'cant');
      when 'dismiss' then perform public.dismiss_delivery(v_t.target_id);
    end case;
  exception when others then
    perform public.stop_acting(v_old);
    raise;
  end;
  perform public.stop_acting(v_old);
  if v_t.action <> 'dismiss' then
    update public.push_action_tokens set used_at = now() where token_hash = v_t.token_hash;
  end if;
  return jsonb_build_object('ok', true, 'action', v_t.action);
end;
$$;
