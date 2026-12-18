// E2E: online presence (club topic), last seen, and live "seen by" read states.
// Runs against a freshly reset local stack (seed data); see tests/e2e/run.mjs.
import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
const URL_ = (process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321'), KEY = (process.env.SUPABASE_PUBLISHABLE_KEY ?? 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH');
const mk = () => createClient(URL_, KEY, { auth: { persistSession: false, autoRefreshToken: false } });
let fails = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const CLUB = '11111111-1111-4111-8111-111111111111';
const sign = async (who) => { const c = mk(); const r = await c.auth.signInWithPassword({ email: `${who}@ganggang.local`, password: 'password123' }); if (r.error) throw r.error; return c; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { for (let t = 0; t < ms; t += 200) { if (fn()) return true; await sleep(200); } return fn(); };
const subscribed = (ch) => new Promise((res) => { ch.subscribe((s) => { if (s !== 'SUBSCRIBED' && s !== 'CHANNEL_ERROR' && s !== 'CLOSED') return; res(s); }); setTimeout(() => res('timeout'), 6000); });
const aiste = await sign('aiste'), tomas = await sign('tomas');
const aisteId = (await aiste.auth.getUser()).data.user.id, tomasId = (await tomas.auth.getUser()).data.user.id;

// Presence: Aistė goes online, Tomas sees her; she leaves, he sees that too.
const tomasSees = new Set();
const tp = tomas.channel(`presence:${CLUB}`, { config: { private: true, presence: { key: tomasId } } })
  .on('presence', { event: 'sync' }, () => { tomasSees.clear(); Object.keys(tp.presenceState()).forEach((k) => tomasSees.add(k)); });
ok((await subscribed(tp)) === 'SUBSCRIBED', 'member joins the club presence topic');
// Like the app, listen for presence too (Realtime then checks presence access).
const ap = aiste.channel(`presence:${CLUB}`, { config: { private: true, presence: { key: aisteId } } })
  .on('presence', { event: 'sync' }, () => {});
ok((await subscribed(ap)) === 'SUBSCRIBED', 'another member joins');
await ap.track({ since: new Date().toISOString() });
ok(await until(() => tomasSees.has(aisteId)), 'Tomas sees Aistė online');
await ap.untrack();
ok(await until(() => !tomasSees.has(aisteId)), 'and offline again when she hides the app');

const outsider = mk();
const op = outsider.channel(`presence:${CLUB}`, { config: { private: true } });
ok((await subscribed(op)) !== 'SUBSCRIBED', 'signed-out users cannot join');
await Promise.all([tomas.removeChannel(tp), aiste.removeChannel(ap), outsider.removeChannel(op)]);

// Last seen
ok(!(await aiste.rpc('touch_last_seen')).error, 'app bumps last seen');
const seen = (await tomas.from('profiles').select('last_seen_at').eq('id', aisteId).single()).data;
ok(seen?.last_seen_at && Date.now() - Date.parse(seen.last_seen_at) < 120_000, 'members see when others were last active');

// Seen by: Tomas watches General; Aistė reads it; Tomas gets her read time live.
const general = (await aiste.from('chat_channels').select('id').eq('club_id', CLUB).eq('slug', 'general').single()).data;
const reads = [];
const rs = tomas.channel(`e2e-reads-${general.id}`)
  .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_read_states', filter: `channel_id=eq.${general.id}` }, (p) => reads.push(p.new));
await subscribed(rs);
await sleep(3000); // change listeners need a moment after SUBSCRIBED
const msg = (await tomas.rpc('send_message', { p_channel_id: general.id, p_body: 'Did you see this?', p_client_id: crypto.randomUUID() })).data;
ok(!(await aiste.rpc('mark_channel_read', { p_channel_id: general.id })).error, 'Aistė reads the channel');
ok(await until(() => reads.some((r) => r.user_id === aisteId)), 'Tomas gets her read time live');
const st = (await tomas.from('chat_read_states').select('user_id, last_read_at').eq('channel_id', general.id).eq('user_id', aisteId).single()).data;
ok(st && Date.parse(st.last_read_at) >= Date.parse(msg.created_at), 'her read time is after his message (shown as seen)');
await tomas.removeChannel(rs);

console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
