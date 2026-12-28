// E2E: private 1-to-1 chats: open, chat live, admins locked out, messages and photos
// gone after 24 h. Runs against a freshly reset local stack; see tests/e2e/run.mjs.
import { sendSealed, attachment, enroll } from './sealed-fixtures.mjs';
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
const [aisteId, tomasId] = [await id(aiste), await id(tomas)];

const opened = await aiste.rpc('open_direct_chat', { p_club_id: CLUB, p_user_id: tomasId });
ok(!opened.error && opened.data.kind === 'direct', `Aistė opens a private chat with Tomas (${opened.error?.message ?? 'ok'})`);
const dm = opened.data;
const again = await tomas.rpc('open_direct_chat', { p_club_id: CLUB, p_user_id: aisteId });
ok(again.data?.id === dm.id, 'Tomas opening it gets the same chat');

// Live message to Tomas
await enroll(tomas);
const live = [];
const sub = tomas.channel(`e2e-dm-${dm.id}`)
  .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_messages', filter: `channel_id=eq.${dm.id}` }, (p) => live.push(p.new.id));
await new Promise((res) => sub.subscribe((s) => s === 'SUBSCRIBED' && res()));
await sleep(3000);
const first = await sendSealed(aiste, dm.id);
ok(!first.error, 'Aistė sends a message');
for (let i = 0; i < 40 && !live.length; i++) await sleep(200);
ok(live.includes(first.data.id), 'Tomas gets it live');
await tomas.removeChannel(sub);

const ov = (await tomas.rpc('chat_overview', { p_club_id: CLUB })).data.find((c) => c.id === dm.id);
ok(ov?.peer_id === aisteId && ov.unread >= 1, 'his chat list shows Aistė with an unread message');

// Admin locked out
ok((await admin.from('chat_messages').select('id').eq('channel_id', dm.id)).data?.length === 0, 'the admin cannot read it');
ok(!(await admin.rpc('chat_overview', { p_club_id: CLUB })).data.some((c) => c.id === dm.id), 'or see it in the list');
ok(!!(await sendSealed(admin, dm.id)).error, 'or post in it');

// Photo + 24 h expiry
const { path, bytes, args } = attachment(dm.id, aisteId);
ok(!(await aiste.storage.from('chat-sealed').upload(path, bytes, { contentType: 'application/octet-stream' })).error, 'photo uploaded');
ok(!(await admin.storage.from('chat-sealed').createSignedUrl(path, 60)).data?.signedUrl, 'the admin cannot open the photo');
ok(!(await sendSealed(aiste, dm.id, args)).error, 'photo sent');

const db = new pg.Client({ connectionString: (process.env.SUPABASE_DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres') });
await db.connect();
await db.query(`update chat_messages set created_at = now() - interval '25 hours' where channel_id = $1`, [dm.id]);
const n = (await db.query(`select public.expire_direct_messages() as n`)).rows[0].n;
ok(n === 2, `messages older than 24 h deleted (${n})`);
ok((await tomas.from('chat_messages').select('id').eq('channel_id', dm.id)).data?.length === 0, 'they are gone for Tomas too');
let left = 1;
for (let i = 0; i < 30 && left; i++) {
  await sleep(500);
  left = (await db.query(`select count(*)::int as n from storage.objects where bucket_id = 'chat-sealed' and name = $1`, [path])).rows[0].n;
}
ok(left === 0, 'the photo file was removed from storage');
await db.end();

console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
