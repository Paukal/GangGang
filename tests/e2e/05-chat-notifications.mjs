// E2E: Chat (overview, paging, realtime, edit, mute, announcements), notification list and settings.
// Runs against a freshly reset local stack (seed data); see tests/e2e/run.mjs.
import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
const URL_ = (process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321'), KEY = (process.env.SUPABASE_PUBLISHABLE_KEY ?? 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH');
const mk = () => createClient(URL_, KEY, { auth: { persistSession: false, autoRefreshToken: false } });
let fails = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const CLUB = '11111111-1111-4111-8111-111111111111';
const sign = async (who) => { const c = mk(); const r = await c.auth.signInWithPassword({ email: `${who}@ganggang.local`, password: 'password123' }); if (r.error) throw r.error; return c; };
const admin = await sign('admin'), aiste = await sign('aiste'), tomas = await sign('tomas');
const tomasId = (await tomas.auth.getUser()).data.user.id;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Overview as the list page loads it
let ov = (await tomas.rpc('chat_overview', { p_club_id: CLUB })).data;
const gen = ov.find((c) => c.slug === 'general');
ok(ov.length === 3 && gen.unread === 4, `overview: 3 channels (${ov.length}), General unread for Tomas = ${gen.unread} (expected 4: Aistė, Admin, hike and dinner announcements)`);
// The seed posts the hike and dinner announcements in the same instant, so either can be last.
ok(gen.last_message?.kind === 'system' && gen.last_message?.body?.startsWith('New event: '), 'overview last message is an event announcement');

// Channel by slug + first page (newest first)
const ch = (await tomas.from('chat_channels').select('*').eq('club_id', CLUB).eq('slug', 'general').maybeSingle()).data;
ok(ch?.name === 'General', 'channel by slug');

// Realtime: Tomas listens to the channel; Aistė posts
const got = []; let subscribed = false;
const rt = tomas.channel(`chat:${ch.id}`).on('postgres_changes', { event: '*', schema: 'public', table: 'chat_messages', filter: `channel_id=eq.${ch.id}` }, (p) => got.push(p))
  .subscribe((s) => { if (s === 'SUBSCRIBED') subscribed = true; });
const clubEvents = []; const rt2 = tomas.channel(`chat-club:${CLUB}`).on('postgres_changes', { event: '*', schema: 'public', table: 'chat_messages', filter: `club_id=eq.${CLUB}` }, () => clubEvents.push(1)).subscribe();
for (let i = 0; i < 40 && !subscribed; i++) await sleep(250);
await sleep(3000);

// Pagination: post 45 messages, then page backwards with the keyset filter
for (let i = 1; i <= 45; i++) await aiste.rpc('send_message', { p_channel_id: ch.id, p_body: `Msg ${i}`, p_client_id: crypto.randomUUID() });
const q = (before) => { let x = tomas.from('chat_messages').select('*').eq('channel_id', ch.id).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(40);
  if (before) x = x.or(`created_at.lt.${before.created_at},and(created_at.eq.${before.created_at},id.lt.${before.id})`); return x; };
const p1 = await q(); ok(!p1.error && p1.data.length === 40 && p1.data[0].body === 'Msg 45', `page 1: ${p1.data?.length} newest messages ${p1.error?.message ?? ''}`);
const p2 = await q(p1.data[39]);
ok(!p2.error && p2.data.length > 0 && !p2.data.some((m) => p1.data.some((n) => n.id === m.id)), `page 2 keyset: ${p2.data?.length} older, no overlap ${p2.error?.message ?? ''}`);
const all = [...p1.data, ...p2.data]; const p3 = p2.data.length === 40 ? await q(p2.data[39]) : { data: [] };
ok(all.length + p3.data.length === 50, `all messages reachable: ${all.length + p3.data.length} (5 seed + 45)`);

await sleep(1500);
ok(got.filter((p) => p.eventType === 'INSERT').length === 45, `realtime: Tomas received ${got.length} inserts`);
ok(clubEvents.length >= 45, 'club-wide stream fires for badge refresh');

// Backfill after reconnect: changedSince
const since = p1.data[5].updated_at;
const bf = await tomas.from('chat_messages').select('*').eq('channel_id', ch.id).gt('updated_at', since).order('created_at').limit(200);
ok(!bf.error && bf.data.length === 5, `backfill since a timestamp: ${bf.data?.length} ${bf.error?.message ?? ''}`);

// Edit → realtime UPDATE
got.length = 0;
const mine = (await aiste.rpc('send_message', { p_channel_id: ch.id, p_body: 'Typo', p_client_id: crypto.randomUUID() })).data;
await aiste.rpc('edit_message', { p_message_id: mine.id, p_body: 'Fixed' });
await sleep(1200);
ok(got.some((p) => p.eventType === 'UPDATE' && p.new.body === 'Fixed' && p.new.edited_at), 'edit arrives live');

// Mark read via RPC, overview drops to 0
await tomas.rpc('mark_channel_read', { p_channel_id: ch.id });
ov = (await tomas.rpc('chat_overview', { p_club_id: CLUB })).data;
ok(ov.find((c) => c.slug === 'general').unread === 0, 'mark read clears unread');

// Mute
await tomas.rpc('set_channel_muted', { p_channel_id: ch.id, p_muted: true });
ov = (await tomas.rpc('chat_overview', { p_club_id: CLUB })).data;
ok(ov.find((c) => c.slug === 'general').muted === true, 'mute shows in overview');

// Announcements: member refused, admin posts, notification realtime for Tomas
const ann = ov.find((c) => c.slug === 'announcements');
const refused = await tomas.rpc('send_message', { p_channel_id: ann.id, p_body: 'hi', p_client_id: crypto.randomUUID() });
ok(refused.error?.code === '42501', 'members cannot post announcements');
const nEvents = []; let nSub = false;
const rt3 = tomas.channel(`notifications:${tomasId}`).on('postgres_changes', { event: '*', schema: 'public', table: 'notifications', filter: `user_id=eq.${tomasId}` }, (p) => nEvents.push(p)).subscribe((s) => { if (s === 'SUBSCRIBED') nSub = true; });
for (let i = 0; i < 40 && !nSub; i++) await sleep(250);
await sleep(500);
await admin.rpc('send_message', { p_channel_id: ann.id, p_body: 'Club dinner moved to Friday', p_client_id: crypto.randomUUID() });
await sleep(1500);
ok(nEvents.some((p) => p.new.category === 'announcement'), 'announcement notification arrives live');

// Notifications page queries
const count = await tomas.from('notifications').select('id', { count: 'exact', head: true }).is('read_at', null);
ok(!count.error && count.count >= 1, `unread count: ${count.count}`);
const list = await tomas.from('notifications').select('*').order('created_at', { ascending: false }).limit(50);
ok(list.data?.[0]?.title === 'Announcement from Admin' && list.data[0].url === '/chat/announcements', `latest notification: ${list.data?.[0]?.title}`);
const mr = await tomas.from('notifications').update({ read_at: new Date().toISOString() }).is('read_at', null).in('id', [list.data[0].id]);
ok(!mr.error, 'mark one read');
await tomas.from('notifications').update({ read_at: new Date().toISOString() }).is('read_at', null);
const after = await tomas.from('notifications').select('id', { count: 'exact', head: true }).is('read_at', null);
ok(after.count === 0, 'mark all read');
const hijack = await tomas.from('notifications').update({ title: 'x' }).eq('user_id', tomasId);
ok(!!hijack.error, 'notification titles are not editable');

// Settings page queries
await tomas.rpc('set_notification_preference', { p_category: 'event_reminder', p_in_app: true, p_push: false });
const prefs = await tomas.from('notification_preferences').select('*');
ok(prefs.data?.length === 1 && prefs.data[0].push === false, 'preference saved and read back');
const others = await aiste.from('notification_preferences').select('*');
ok(others.data?.length === 0, 'preferences are private');
const sub = await tomas.rpc('save_push_subscription', { p_endpoint: 'https://fcm.googleapis.com/fcm/send/abc', p_p256dh: 'BKey', p_auth: 'auth', p_user_agent: 'e2e' });
ok(!sub.error, `save subscription ${sub.error?.message ?? ''}`);
const del = await tomas.rpc('delete_push_subscription', { p_endpoint: 'https://fcm.googleapis.com/fcm/send/abc' });
ok(!del.error && (await tomas.from('push_subscriptions').select('id')).data.length === 0, 'delete subscription (sign-out)');

// Admin channel management
const nc = await admin.rpc('create_channel', { p_club_id: CLUB, p_name: 'Book club', p_description: 'Monthly reads' });
ok(nc.data?.slug === 'book-club', `admin creates channel: ${nc.data?.slug} ${nc.error?.message ?? ''}`);
const mc = await tomas.rpc('create_channel', { p_club_id: CLUB, p_name: 'Mine', p_description: '' });
ok(!mc.error && mc.data?.created_by, `members can create channels too (${mc.error?.message ?? 'ok'})`);
const rasa = mk();
await rasa.auth.signInWithPassword({ email: 'rasa@ganggang.local', password: 'password123' });
const pc = await rasa.rpc('create_channel', { p_club_id: CLUB, p_name: 'Paused', p_description: '' });
ok(pc.error?.code === '42501', 'paused members cannot create channels');
const arch = await admin.rpc('update_channel', { p_channel_id: nc.data.id, p_name: 'Book club', p_description: 'Monthly reads', p_archived: true });
ok(arch.data?.is_archived === true, 'admin archives a channel');
const post = await tomas.rpc('send_message', { p_channel_id: nc.data.id, p_body: 'late', p_client_id: crypto.randomUUID() });
ok(!!post.error, 'cannot post in an archived channel');

for (const c of [rt, rt2, rt3]) await tomas.removeChannel(c);
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
