// E2E: chat photos (upload, send, read via signed URL, cleanup) and the typing indicator.
// Runs against a freshly reset local stack (seed data); see tests/e2e/run.mjs.
import crypto from 'node:crypto';
import pg from 'pg';
import { createClient } from '@supabase/supabase-js';
const URL_ = (process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321'), KEY = (process.env.SUPABASE_PUBLISHABLE_KEY ?? 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH');
const mk = () => createClient(URL_, KEY, { auth: { persistSession: false, autoRefreshToken: false } });
let fails = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const CLUB = '11111111-1111-4111-8111-111111111111';
const sign = async (who) => { const c = mk(); const r = await c.auth.signInWithPassword({ email: `${who}@ganggang.local`, password: 'password123' }); if (r.error) throw r.error; return c; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const aiste = await sign('aiste'), tomas = await sign('tomas');
const aisteId = (await aiste.auth.getUser()).data.user.id;
const general = (await aiste.from('chat_channels').select('id').eq('club_id', CLUB).eq('slug', 'general').single()).data;

// A tiny valid PNG (1x1).
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const path = `${CLUB}/${general.id}/${aisteId}/${crypto.randomUUID()}.png`;
const up = await aiste.storage.from('chat-photos').upload(path, new Blob([png], { type: 'image/png' }), { contentType: 'image/png' });
ok(!up.error, `member uploads a photo (${up.error?.message ?? 'ok'})`);
const bad = await tomas.storage.from('chat-photos').upload(`${CLUB}/${general.id}/${aisteId}/x.png`, new Blob([png], { type: 'image/png' }), { contentType: 'image/png' });
ok(!!bad.error, 'cannot upload into someone else\'s folder');

ok(!!(await tomas.storage.from('chat-photos').createSignedUrl(path, 60)).error, 'unattached photo is private');
const sent = await aiste.rpc('send_message', { p_channel_id: general.id, p_body: '', p_client_id: crypto.randomUUID(), p_photos: [{ path, w: 1, h: 1 }] });
ok(!sent.error && sent.data.photos.length === 1, `photo message sent (${sent.error?.message ?? 'ok'})`);

const signed = await tomas.storage.from('chat-photos').createSignedUrl(path, 60);
ok(!signed.error && signed.data?.signedUrl, 'other members get a signed URL');
const res = await fetch(signed.data.signedUrl);
ok(res.ok && (await res.arrayBuffer()).byteLength === png.length, 'and can download the photo');
const outsider = mk();
ok(!!(await outsider.storage.from('chat-photos').createSignedUrl(path, 60)).error, 'signed-out users cannot');

const ov = (await tomas.rpc('chat_overview', { p_club_id: CLUB })).data.find((c) => c.slug === 'general');
ok(ov.last_message.body === '', 'overview carries the empty caption (shown as 📷 Photo)');

ok(!(await aiste.rpc('delete_message', { p_message_id: sent.data.id })).error, 'message deleted');
ok(!!(await tomas.storage.from('chat-photos').createSignedUrl(path, 60)).error, 'deletion immediately prevents new signed URLs');
const db = new pg.Client({ connectionString: (process.env.SUPABASE_DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres') });
await db.connect();
let left = 1;
for (let i = 0; i < 30 && left; i++) {
  await sleep(500);
  left = (await db.query(`select count(*)::int as n from storage.objects where bucket_id = 'chat-photos' and name = $1`, [path])).rows[0].n;
}
ok(left === 0, 'server cleanup removes the last attachment without a client delete');
await db.end();

// Typing: Tomas sees Aistė typing on the private topic; an outsider cannot join.
const got = [];
const tch = tomas.channel(`typing:${general.id}`, { config: { private: true, broadcast: { self: false } } })
  .on('broadcast', { event: 'typing' }, ({ payload }) => got.push(payload.user_id));
await new Promise((res, rej) => tch.subscribe((s, e) => s === 'SUBSCRIBED' ? res() : (s === 'CHANNEL_ERROR' ? rej(e) : null)));
const ach = aiste.channel(`typing:${general.id}`, { config: { private: true, broadcast: { self: false } } });
await new Promise((res) => ach.subscribe((s) => s === 'SUBSCRIBED' && res()));
await sleep(500);
await ach.send({ type: 'broadcast', event: 'typing', payload: { user_id: aisteId } });
await sleep(1500);
ok(got.includes(aisteId), 'members see who is typing');

const anon = mk();
const status = await new Promise((res) => {
  anon.channel(`typing:${general.id}`, { config: { private: true } }).subscribe((s) => { if (s !== 'SUBSCRIBED' || true) res(s); });
  setTimeout(() => res('timeout'), 5000);
});
ok(status !== 'SUBSCRIBED', `signed-out users cannot join the typing topic (${status})`);

await tomas.removeChannel(tch); await aiste.removeChannel(ach);
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
