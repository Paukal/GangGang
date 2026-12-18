// E2E: private and temporary channels, through the same calls the app makes.
// Runs against a freshly reset local stack (seed data); see tests/e2e/run.mjs.
import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import pg from 'pg';
const URL_ = (process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321'), KEY = (process.env.SUPABASE_PUBLISHABLE_KEY ?? 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH');
const mk = () => createClient(URL_, KEY, { auth: { persistSession: false, autoRefreshToken: false } });
let fails = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const CLUB = '11111111-1111-4111-8111-111111111111';
const sign = async (who) => { const c = mk(); const r = await c.auth.signInWithPassword({ email: `${who}@ganggang.local`, password: 'password123' }); if (r.error) throw r.error; return c; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const admin = await sign('admin'), aiste = await sign('aiste'), tomas = await sign('tomas');
const id = async (c) => (await c.auth.getUser()).data.user.id;
const [adminId, tomasId] = [await id(admin), await id(tomas)];
const overview = async (c) => (await c.rpc('chat_overview', { p_club_id: CLUB })).data ?? [];

// Aistė (a regular member) creates a private, temporary channel with Tomas.
const created = await aiste.rpc('create_channel', {
  p_club_id: CLUB, p_name: 'Surprise party', p_description: 'Shh', p_member_ids: [tomasId], p_expires_days: 5,
});
ok(!created.error, `a member creates a private temporary channel (${created.error?.message ?? 'ok'})`);
const ch = created.data;
ok(ch.visibility === 'members' && !!ch.expires_at, 'it is private and has an expiry');

const tomasSees = (await overview(tomas)).find((c) => c.id === ch.id);
ok(tomasSees?.is_member === true, 'picked members see it in their list');
const adminSees = (await overview(admin)).find((c) => c.id === ch.id);
ok(adminSees && adminSees.is_member === false, 'the admin sees it too, marked as not picked');

const members = (await tomas.from('chat_channel_members').select('user_id').eq('channel_id', ch.id).eq('is_member', true)).data ?? [];
ok(members.length === 2, 'members can see who is in it');

// Live: Tomas receives Aistė's message through realtime.
const live = [];
const sub = tomas.channel(`e2e-private-${ch.id}`)
  .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_messages', filter: `club_id=eq.${CLUB}` }, (p) => live.push(p.new.body));
await new Promise((res, rej) => sub.subscribe((s, e) => s === 'SUBSCRIBED' ? res() : (s === 'CHANNEL_ERROR' ? rej(e) : null)));
// Change listeners need a moment after SUBSCRIBED (suite 05 waits the same).
await sleep(3000);
ok(!(await aiste.rpc('send_message', { p_channel_id: ch.id, p_body: 'Party on Friday', p_client_id: crypto.randomUUID() })).error, 'message sent');
const general = (await aiste.from('chat_channels').select('id').eq('club_id', CLUB).eq('slug', 'general').single()).data;
await aiste.rpc('send_message', { p_channel_id: general.id, p_body: 'Control message', p_client_id: crypto.randomUUID() });
for (let i = 0; i < 50 && live.length < 2; i++) await sleep(200);
ok(live.includes('Party on Friday'), `picked members get it live (${JSON.stringify(live)})`);
await tomas.removeChannel(sub);

// The creator takes Tomas out: he loses the channel and its history.
ok(!(await aiste.rpc('set_channel_access', { p_channel_id: ch.id, p_member_ids: [adminId] })).error, 'creator changes the members');
ok(!(await overview(tomas)).some((c) => c.id === ch.id), 'removed members no longer see it');
const hidden = await tomas.from('chat_messages').select('id').eq('channel_id', ch.id);
ok(!hidden.error && hidden.data.length === 0, 'nor its messages');
const post = await tomas.rpc('send_message', { p_channel_id: ch.id, p_body: 'hi', p_client_id: crypto.randomUUID() });
ok(!!post.error, 'nor can they post');
const typing = tomas.channel(`typing:${ch.id}`, { config: { private: true } });
const typingState = await new Promise((res) => { typing.subscribe((s) => { if (s !== 'SUBSCRIBED' && s !== 'CLOSED') return; res(s); }); setTimeout(() => res('timeout'), 4000); });
ok(typingState !== 'SUBSCRIBED', 'nor join its typing indicator');
await tomas.removeChannel(typing);

// Tomas can't change a channel he didn't create.
ok(!!(await tomas.rpc('set_channel_expiry', { p_channel_id: ch.id, p_days: null })).error, 'other members cannot change it');

// Admin makes it permanent and open to everyone.
ok(!(await admin.rpc('set_channel_expiry', { p_channel_id: ch.id, p_days: null })).error, 'admin makes it permanent');
ok(!(await admin.rpc('set_channel_access', { p_channel_id: ch.id, p_member_ids: null })).error, 'and open to everyone');
const back = (await overview(tomas)).find((c) => c.id === ch.id);
ok(back && back.visibility === 'everyone' && back.expires_at === null, 'everyone sees it again, no expiry');

// The club's own channels stay public and permanent.
const trips = (await admin.from('chat_channels').select('id').eq('club_id', CLUB).eq('slug', 'trips').single()).data;
ok(!!(await admin.rpc('set_channel_access', { p_channel_id: trips.id, p_member_ids: [adminId] })).error, 'Trips and activities cannot be made private');

// Expiry: a temporary channel with a photo is deleted, and dispatch-push removes the file.
const tmp = (await aiste.rpc('create_channel', { p_club_id: CLUB, p_name: 'One day', p_description: '', p_member_ids: null, p_expires_days: 1 })).data;
const aisteId = await id(aiste);
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const path = `${CLUB}/${tmp.id}/${aisteId}/${crypto.randomUUID()}.png`;
ok(!(await aiste.storage.from('chat-photos').upload(path, new Blob([png], { type: 'image/png' }), { contentType: 'image/png' })).error, 'photo uploaded into the temporary channel');
ok(!(await aiste.rpc('send_message', { p_channel_id: tmp.id, p_body: 'pic', p_client_id: crypto.randomUUID(), p_photos: [{ path, w: 1, h: 1 }] })).error, 'photo message sent');

const db = new pg.Client({ connectionString: (process.env.SUPABASE_DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres') });
await db.connect();
const deleted = (await db.query(`select public.run_channel_expiry(now() + interval '25 hours') as n`)).rows[0].n;
ok(deleted >= 1, `expired channel deleted (${deleted})`);
ok(!(await overview(aiste)).some((c) => c.id === tmp.id), 'it is gone from the list');
let left = 1;
for (let i = 0; i < 30 && left; i++) {
  await sleep(500);
  left = (await db.query(`select count(*)::int as n from storage.objects where bucket_id = 'chat-photos' and name = $1`, [path])).rows[0].n;
}
ok(left === 0, 'its photo file was removed from storage');
const queue = (await db.query(`select count(*)::int as n from storage_cleanup`)).rows[0].n;
ok(queue === 0, `cleanup queue is empty (${queue})`);
await db.end();

console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
