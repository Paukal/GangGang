// E2E: Web Push end to end: a fake push service decrypts what dispatch-push sends.
// Runs against a freshly reset local stack (seed data); see tests/e2e/run.mjs.
import http from 'node:http';
import { sendSealed } from './sealed-fixtures.mjs';
import crypto from 'node:crypto';
import pg from 'pg';
import { createClient } from '@supabase/supabase-js';
const URL_ = (process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321'), KEY = (process.env.SUPABASE_PUBLISHABLE_KEY ?? 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH');
const mk = () => createClient(URL_, KEY, { auth: { persistSession: false, autoRefreshToken: false } });
let fails = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const CLUB = '11111111-1111-4111-8111-111111111111';
// Address at which the Supabase containers reach this machine (Linux CI: the Docker network gateway).
const MOCK_HOST = process.env.PUSH_MOCK_HOST ?? 'host.docker.internal';
const TOMAS = 'aaaaaaaa-0000-4000-8000-000000000003';

// Subscriber (browser) keys
const ua = crypto.createECDH('prime256v1'); ua.generateKeys();
const authSecret = crypto.randomBytes(16);
const decrypt = (body) => {
  const salt = body.subarray(0, 16), idlen = body[20], asPub = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
  const shared = ua.computeSecret(asPub);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPub]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret, info, 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce); d.setAuthTag(ct.subarray(ct.length - 16));
  const pt = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  return pt.subarray(0, pt.lastIndexOf(2)).toString();
};

const received = [];
const server = http.createServer((req, res) => {
  const chunks = []; req.on('data', (c) => chunks.push(c)).on('end', () => {
    received.push({ path: req.url, headers: req.headers, body: Buffer.concat(chunks) });
    const retry = req.url.startsWith('/retry') && received.filter((r) => r.path.startsWith('/retry')).length === 1;
    res.writeHead(req.url.startsWith('/gone') ? 410 : retry ? 503 : 201).end();
  });
}).listen(54399, '0.0.0.0');

const db = new pg.Client({ connectionString: (process.env.SUPABASE_DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres') });
await db.connect();
// Earlier suites leave Tomas with General muted/just read and recent pushes, all of
// which rightly suppress chat pushes. Start this suite from a clean slate for him.
await db.query(`delete from chat_channel_members where user_id = $1`, [TOMAS]);
await db.query(`delete from chat_read_states where user_id = $1`, [TOMAS]);
await db.query(`delete from notification_deliveries where user_id = $1`, [TOMAS]);
// Ensure the stacked notification also gets tested when suite 06 runs alone.
const aiste = mk(); await aiste.auth.signInWithPassword({ email: 'aiste@ganggang.local', password: 'password123' });
const ch = (await aiste.from('chat_channels').select('id').eq('club_id', CLUB).eq('slug', 'general').single()).data;
ok(!(await sendSealed(aiste, ch.id)).error, 'an earlier encrypted message is unread');
// Register the mock endpoints only after this message, to exercise just one push.
// Local-only: allow plain-http mock endpoints.
await db.query(`alter table push_subscriptions drop constraint if exists push_subscriptions_endpoint_check`);
const b64 = (b) => Buffer.from(b).toString('base64url');
await db.query(`insert into push_subscriptions (user_id, endpoint, p256dh, auth) values
  ($1, 'http://${MOCK_HOST}:54399/ok/1', $2, $3),
  ($1, 'http://${MOCK_HOST}:54399/retry/3', $2, $3),
  ($1, 'http://${MOCK_HOST}:54399/gone/2', $2, $3)`, [TOMAS, b64(ua.getPublicKey()), b64(authSecret)]);

const sent = await sendSealed(aiste, ch.id);
ok(!sent.error, 'Aistė sends a chat message');

for (let i = 0; i < 30 && received.length < 3; i++) await new Promise((r) => setTimeout(r, 500));
ok(received.length === 3, `push service received ${received.length} requests (expected 3: ok + gone + transient)`);
const okReq = received.find((r) => r.path.startsWith('/ok'));
ok(okReq?.headers['content-encoding'] === 'aes128gcm' && /^vapid t=.+, k=.+/.test(okReq.headers.authorization ?? ''), 'encrypted with VAPID auth');
ok(okReq?.headers.topic?.length <= 32 && okReq?.headers.urgency === 'high', `topic header set (${okReq?.headers.topic})`);
ok(Number(okReq?.headers.ttl) === 3 * 24 * 3600, 'permanent chat messages retain the three-day provider TTL');
let msg; try { msg = JSON.parse(decrypt(okReq.body)); } catch (e) { console.log(e); }
ok(msg?.owner === TOMAS, 'the push names the account that owns this delivery');
// Tomas has older unread messages in General, so the notification stacks: count + latest sender.
ok(/^General · \d+ new messages$/.test(msg?.notification?.title ?? '') && msg.notification.body.split('\n').pop() === 'Aistė: Encrypted message' && msg.notification.data?.chat?.latest === 'Aistė: Encrypted message', `payload decrypts: ${JSON.stringify(msg?.notification?.title)} / ${JSON.stringify(msg?.notification?.body)}`);
ok(msg?.notification?.data?.onActionClick?.default?.url === '/chat/general', 'click opens the channel');
ok(typeof msg?.notification?.data?.badge === 'number' && msg.notification.data.badge >= 1, `push carries the app-icon count (${msg?.notification?.data?.badge})`);
ok(JSON.stringify(msg?.notification?.actions?.map((a) => a.action)) === '["react","reply"]', 'chat push has 👍 and Reply buttons');
ok(/\/functions\/v1\/push-action\?t=[0-9a-f]{48}$/.test(msg?.notification?.data?.dismiss ?? ''), 'push carries the "swiped away" link');
ok(/^\/chat\/general\?reply=[0-9a-f-]{36}$/.test(msg?.notification?.data?.onActionClick?.reply?.url ?? ''), 'Reply opens the chat replying to that message');
// Move the retry time forward after completion and simulate the next cron tick.
let due = false;
for (let i = 0; i < 30 && !due; i++) {
  due = (await db.query(`update notification_deliveries set next_attempt_at = now()
    where user_id = $1 and status = 'pending' and sent_at is not null and attempts = 1`, [TOMAS])).rowCount === 1;
  if (!due) await new Promise((r) => setTimeout(r, 200));
}
ok(due, 'partial success preserves the retry');
await db.query('select public.kick_push_dispatch()');
for (let i = 0; i < 30 && received.length < 4; i++) await new Promise((r) => setTimeout(r, 500));
ok(received.length === 4 && received[3].path === '/retry/3', 'only the 503 endpoint was retried');
// Press 👍 the way the service worker does (a plain GET of the button's URL).
const local = (u) => u.replace(/^https?:\/\/[^/]+/, URL_);
const reactUrl = msg?.notification?.data?.onActionClick?.react;
ok(reactUrl?.operation === 'sendRequest', 'button runs in the background');
const pressed = await fetch(local(reactUrl.url));
ok(pressed.status === 200, `👍 button works (${pressed.status})`);
const r = (await db.query(`select r.emoji from chat_reactions r join chat_messages m on m.id = r.message_id where r.user_id = $1 and m.id = $2`, [TOMAS, sent.data.id])).rows;
ok(r[0]?.emoji === '👍', 'Tomas reacted 👍 from the notification');

await new Promise((r) => setTimeout(r, 1000));
const st = (await db.query(`select status, sent_at is not null as s from notification_deliveries where user_id = $1`, [TOMAS])).rows;
ok(st.length === 1 && st[0].status === 'sent', `delivery marked sent (${JSON.stringify(st)})`);
const subs = (await db.query(`select endpoint from push_subscriptions where user_id = $1`, [TOMAS])).rows;
ok(subs.length === 2 && !subs.some(s => s.endpoint.includes('/gone/')), 'gone subscription was removed');
await db.query("delete from push_subscriptions where user_id=$1 and endpoint like '%/retry/3'", [TOMAS]);

// Simulate provider queuing for a sleeping phone. A short-lived chat
// notification must not keep the ordinary three-day retention window.
received.length = 0;
const timed = await sendSealed(aiste, ch.id, { p_expires_in: 60 });
ok(!timed.error, 'a one-minute message was sent');
for (let i = 0; i < 30 && !received.length; i++) await new Promise((r) => setTimeout(r, 500));
const ttl = Number(received[0]?.headers.ttl);
ok(ttl > 0 && ttl <= 60, `provider TTL respects the remaining message timer (${ttl}s)`);

// Notification push (event created by admin → Tomas)
received.length = 0;
const admin = mk(); await admin.auth.signInWithPassword({ email: 'admin@ganggang.local', password: 'password123' });
const ev = await admin.rpc('create_event', { p_club_id: CLUB, p_request_id: crypto.randomUUID(), p_category: 'trip', p_title: 'Sauna evening', p_description: '', p_starts_at: new Date(Date.now() + 5 * 86400e3).toISOString(), p_ends_at: null, p_location: 'Spa', p_external_url: null, p_host_id: null });
ok(!ev.error, 'admin creates an event');
for (let i = 0; i < 30 && received.length < 1; i++) await new Promise((r) => setTimeout(r, 500));
let n; try { n = JSON.parse(decrypt(received[0].body)); } catch {}
ok(n?.notification?.title === 'New event: Sauna evening' && n.notification.data.url === `/events/${ev.data.id}`, `event notification pushed (${n?.notification?.title})`);
ok(Number(received[0]?.headers.ttl) === 3 * 24 * 3600, 'event TTL remains unchanged');
ok(JSON.stringify(n?.notification?.actions?.map((a) => a.title)) === `["Going","Can't go"]`, 'event push has Going and Can\'t go buttons');
const going = await fetch(local(n.notification.data.onActionClick.going.url));
const rsvp = (await db.query(`select rsvp from event_attendance where event_id = $1 and user_id = $2`, [ev.data.id, TOMAS])).rows;
ok(going.status === 200 && rsvp[0]?.rsvp === 'attending', 'Going from the notification sets the RSVP');
const junk = await fetch(`${URL_}/functions/v1/push-action?t=${'0'.repeat(48)}`);
ok(junk.status === 409, `an unknown button is refused (${junk.status})`);

// Bad secret is refused by the function
const bad = await fetch(`${URL_}/functions/v1/dispatch-push`, { method: 'POST', headers: { 'x-dispatch-secret': 'nope', 'Content-Type': 'application/json' }, body: '{}' });
ok(bad.status === 403, `function refuses a wrong secret (${bad.status})`);

server.close(); await db.end();
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
