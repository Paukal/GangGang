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
  array['get_invitation(text)'],
  'only get_invitation is executable by anon (invite page before sign-in)'
);

-- Allow-list of RPCs/helpers callable by signed-in users. Extend deliberately.
select is(
  array(
    select p.oid::regprocedure::text from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and has_function_privilege('authenticated', p.oid, 'execute')
    order by 1
  ),
  -- Keep comparison independent of how the database locale sorts '(' and '_'.
  array(select unnest(array[
    'accept_invitation_token(text)','add_club_emoji(uuid,text,text,boolean)','add_photo_comment(uuid,text,uuid)','add_poll_option(uuid,text)','call_heartbeat(uuid)','can_access_chat_photo(text,boolean)','can_access_chat_sealed(text,boolean)','can_access_event_photo(text,boolean)','can_access_fund_receipt(text,boolean)','set_fund_settings(uuid,text,text,integer,timestamp with time zone)','report_fund_payment(uuid,integer,date,text,uuid)','review_fund_entry(uuid,boolean)','add_fund_entry(uuid,text,uuid,integer,date,text,text,uuid)','delete_fund_entry(uuid)','fund_snapshot(uuid,date)',
    'can_access_week(uuid)','can_manage_channel(uuid)',
    'can_read_avatar_folder(text)','can_see_channel(uuid)','can_see_poll(uuid)','can_use_call_topic(text)','can_use_club_emoji_folder(text)','can_use_presence_topic(text)','can_use_typing_topic(text)',
    'cancel_event(uuid,text)',
    'cancel_scheduled_message(uuid)','chat_claim_keys(uuid,jsonb,uuid[],uuid,uuid)','chat_delivery_status(uuid)','chat_device_keys(uuid,jsonb,jsonb)','chat_key_backup()','chat_key_roster(uuid)','chat_key_set(jsonb,text,text,jsonb,text)','chat_overview(uuid)','chat_remove_device(uuid)','chat_server_time()','check_in(uuid,boolean)','club_leaderboard(uuid,text)',
    'chat_history_enable(jsonb,text,text,text,text,text)','chat_history_status()','chat_history_missing(uuid,integer)',
    'chat_history_put(jsonb,jsonb,text)','chat_history_get(uuid,text)',
    'add_mood_reply(uuid,uuid,text)','clear_channel(uuid)',
    'club_scores(uuid)','club_week_start(uuid,timestamp with time zone)',
    'confirm_attendance(uuid,uuid[])',
    'create_channel(uuid,text,text,uuid[],integer)',
    'create_event(uuid,uuid,event_category,text,text,timestamp with time zone,timestamp with time zone,text,text,uuid)',
    'create_invitation(uuid,text,text)','create_poll(uuid,uuid,uuid,uuid,text,text[],timestamp with time zone)',
    'delete_club_emoji(uuid)','delete_message(uuid)','delete_mood_reply(uuid)','delete_photo_comment(uuid)','delete_poll(uuid)',
    'delete_push_subscription(text)',
    
    'edit_message(uuid,text)','end_out(uuid)',
    'ensure_current_week(uuid)','ensure_future_week(uuid,date)',
    'get_invitation(text)','home_week(uuid)',
    'is_club_admin(uuid)',
    'is_club_member(uuid)','join_call(uuid,uuid)','leave_call(uuid,boolean,uuid,boolean)',
    'mark_channel_read(uuid,timestamp with time zone)','mark_channel_unread(uuid)','mark_voice_played(uuid)','open_direct_chat(uuid,uuid)',
    'override_organizer(uuid,uuid)',
    'preview_rotation(uuid,integer)','reopen_out(uuid)','repeat_last_week(uuid)',
    
    'request_organizer_replacement(uuid,text)','resolve_poll(uuid)','respond_organizer_offer(uuid,boolean)','respond_out(uuid,text)','respond_volunteer_request(uuid,boolean)',
    'revoke_invitation(uuid)',
    'save_push_subscription(text,text,text,text)','schedule_message(uuid,text,timestamp with time zone,uuid[])','search_messages(uuid,text,uuid)',
    
    'set_message_gamble(uuid,text,text,text,smallint)','gamble_answer(uuid)','open_gamble_free(uuid)','place_gamble_bet(uuid,smallint,integer)','set_member_gamble_every(uuid,uuid,smallint,text,text,text)','title_catalog()','my_gamble_turn(uuid)','member_top_emojis(uuid,uuid)',
    'send_call_signal(uuid,jsonb)','send_big_emoji(uuid,text,smallint,uuid)','send_location(uuid,double precision,double precision,double precision,integer,uuid,boolean)','send_message(uuid,text,uuid,jsonb,uuid[],boolean,uuid,integer,boolean,boolean)','open_hidden_photo(uuid)','set_message_gift(uuid,boolean)','set_member_gift_photos(uuid,uuid,boolean)','send_message_before(timestamp with time zone,uuid,text,uuid,jsonb,uuid[],boolean,uuid,integer,boolean,boolean)','send_sealed_message(uuid,uuid,text,jsonb,timestamp with time zone,uuid,integer,text[],uuid[],integer,boolean,boolean,boolean,boolean,jsonb)','revise_sealed_message(uuid,integer,text,jsonb,boolean)','schedule_sealed_message(uuid,uuid,text,jsonb,timestamp with time zone,uuid,uuid[])','send_test_push()','set_channel_access(uuid,uuid[])','set_channel_expiry(uuid,integer)','set_channel_muted(uuid,boolean)','set_channel_photo(uuid,text)','set_event_organizer(uuid,uuid)','set_event_pinned(uuid,boolean)','set_member_score(uuid,uuid,integer,integer,integer,text)','set_message_pin(uuid,boolean)','set_mood_like(uuid,uuid,boolean)','set_mood_reaction(uuid,uuid,text)','set_my_day(uuid,date,availability_state)','set_nickname(uuid,text)','send_lock_test(text)','push_delay_status(text)',
    'set_notification_preference(text,boolean,boolean)','set_out_hype(uuid,smallint)','set_out_tipsy(uuid,smallint)','set_photo_comment_like(uuid,boolean)','set_photo_reaction(uuid,text)','set_poll_vote(uuid,boolean)','set_quiet_hours(boolean,time without time zone,time without time zone,boolean)','set_reaction(uuid,text)',
    'set_channel_wallpaper(uuid,text)','set_phone_presence(boolean)',
    'set_rotation_order(uuid,uuid[])',
    'set_rsvp(uuid,rsvp_state)','set_turn_length(uuid,text,integer)',
    
    'shares_club_with(uuid)','start_call(uuid,boolean,uuid)','start_out(uuid,text,text,integer,jsonb,smallint,smallint,boolean)','stop_live_location(uuid)',
    'submit_week(uuid,jsonb,smallint,text,boolean)',
    'take_over_organizer(uuid)','touch_chat_view(uuid,boolean)','touch_last_seen()',
    'update_channel(uuid,text,text,boolean)',
    'update_event(uuid,event_category,text,text,timestamp with time zone,timestamp with time zone,text,text,uuid)','update_live_location(uuid,double precision,double precision,double precision)',
    'volunteer_state(uuid)','volunteer_to_organize(uuid)',
    'week_summary(uuid)'
  ]) order by 1),
  'only allow-listed functions are executable by authenticated'
);

select * from finish();
rollback;
