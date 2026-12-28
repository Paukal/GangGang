// E2E: private and temporary channels, through the same calls the app makes.
// Runs against a freshly reset local stack (seed data); see tests/e2e/run.mjs.
import { sendSealed, attachment } from './sealed-fixtures.mjs';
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
  .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_messages', filter: `club_id=eq.${CLUB}` }, (p) => live.push(p.new.id));
await new Promise((res, rej) => sub.subscribe((s, e) => s === 'SUBSCRIBED' ? res() : (s === 'CHANNEL_ERROR' ? rej(e) : null)));
// Change listeners need a moment after SUBSCRIBED (suite 05 waits the same).
await sleep(3000);
const first = await sendSealed(aiste, ch.id);
ok(!first.error, 'message sent');
const general = (await aiste.from('chat_channels').select('id').eq('club_id', CLUB).eq('slug', 'general').single()).data;
await sendSealed(aiste, general.id);
for (let i = 0; i < 50 && live.length < 2; i++) await sleep(200);
ok(live.includes(first.data.id), `picked members get it live (${JSON.stringify(live)})`);
await tomas.removeChannel(sub);

// The creator takes Tomas out: he loses the channel and its history.
ok(!(await aiste.rpc('set_channel_access', { p_channel_id: ch.id, p_member_ids: [adminId] })).error, 'creator changes the members');
ok(!(await overview(tomas)).some((c) => c.id === ch.id), 'removed members no longer see it');
const hidden = await tomas.from('chat_messages').select('id').eq('channel_id', ch.id);
ok(!hidden.error && hidden.data.length === 0, 'nor its messages');
const post = await sendSealed(tomas, ch.id);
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
const trips = (await admin.from('chat_channels').select('id').eq('club_id', CLUB).eq('slug', 'general').single()).data;
ok(!!(await admin.rpc('set_channel_access', { p_channel_id: trips.id, p_member_ids: [adminId] })).error, 'General cannot be made private');

// Expiry: a temporary channel with a photo is deleted, and dispatch-push removes the file.
const tmp = (await aiste.rpc('create_channel', { p_club_id: CLUB, p_name: 'One day', p_description: '', p_member_ids: null, p_expires_days: 1 })).data;
const aisteId = await id(aiste);
const { path, bytes, args } = attachment(tmp.id, aisteId);
ok(!(await aiste.storage.from('chat-sealed').upload(path, bytes, { contentType: 'application/octet-stream' })).error, 'photo uploaded into the temporary channel');
ok(!(await sendSealed(aiste, tmp.id, args)).error, 'photo message sent');

const db = new pg.Client({ connectionString: (process.env.SUPABASE_DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres') });
await db.connect();
const deleted = (await db.query(`select public.run_channel_expiry(now() + interval '25 hours') as n`)).rows[0].n;
ok(deleted >= 1, `expired channel deleted (${deleted})`);
ok(!(await overview(aiste)).some((c) => c.id === tmp.id), 'it is gone from the list');
let left = 1;
for (let i = 0; i < 30 && left; i++) {
  await sleep(500);
  left = (await db.query(`select count(*)::int as n from storage.objects where bucket_id = 'chat-sealed' and name = $1`, [path])).rows[0].n;
}
ok(left === 0, 'its photo file was removed from storage');
const queue = (await db.query(`select count(*)::int as n from storage_cleanup`)).rows[0].n;
ok(queue === 0, `cleanup queue is empty (${queue})`);
await db.end();

console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
