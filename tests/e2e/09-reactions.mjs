// E2E: emoji reactions on chat messages, with the page's queries and realtime.
// Runs against a freshly reset local stack (seed data); see tests/e2e/run.mjs.
import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
const URL_ = (process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321'), KEY = (process.env.SUPABASE_PUBLISHABLE_KEY ?? 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH');
const mk = () => createClient(URL_, KEY, { auth: { persistSession: false, autoRefreshToken: false } });
let fails = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const CLUB = '11111111-1111-4111-8111-111111111111';
const sign = async (who) => { const c = mk(); const r = await c.auth.signInWithPassword({ email: `${who}@ganggang.local`, password: 'password123' }); if (r.error) throw r.error; return c; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const aiste = await sign('aiste'), tomas = await sign('tomas');
const aisteId = (await aiste.auth.getUser()).data.user.id;
const tomasId = (await tomas.auth.getUser()).data.user.id;

const general = (await aiste.from('chat_channels').select('id').eq('club_id', CLUB).eq('slug', 'general').single()).data;
const sent = await aiste.rpc('send_message', { p_channel_id: general.id, p_body: 'Who is up for bowling?', p_client_id: crypto.randomUUID() });
ok(!sent.error, `message sent (${sent.error?.message ?? 'ok'})`);
const msgId = sent.data.id;

// Aistė watches reactions in General, like the chat page
const seen = [];
const ch = aiste.channel('react-e2e').on('postgres_changes',
  { event: '*', schema: 'public', table: 'chat_reactions', filter: `channel_id=eq.${general.id}` },
  (p) => seen.push(p.new));
await new Promise((res) => ch.subscribe((s) => s === 'SUBSCRIBED' && res()));
await sleep(1500);

// Earlier suites leave Aistė other reaction notifications; count only this run's.
const runStart = new Date(Date.now() - 1000).toISOString();
ok(!(await tomas.rpc('set_reaction', { p_message_id: msgId, p_emoji: '👍' })).error, 'member reacts');
ok(!(await tomas.rpc('set_reaction', { p_message_id: msgId, p_emoji: '🎳' })).error, 'and switches emoji');
const rows = (await aiste.from('chat_reactions').select('message_id, user_id, emoji, updated_at').in('message_id', [msgId])).data;
ok(rows.length === 1 && rows[0].emoji === '🎳' && rows[0].user_id === tomasId, 'one reaction per person, latest emoji');
ok(!!(await tomas.rpc('set_reaction', { p_message_id: msgId, p_emoji: 'hello' })).error, 'text is refused');
const notes = (await aiste.from('notifications').select('title, url, category').eq('category', 'reaction').gte('created_at', runStart)).data;
ok(notes.length === 1 && notes[0].title.includes('reacted 👍 to your message') && notes[0].url === '/chat/general', 'author notified once');

ok(!(await tomas.rpc('set_reaction', { p_message_id: msgId, p_emoji: null })).error, 'reaction removed');
await sleep(2500);
ok(seen.length >= 3 && seen.at(-1).emoji === null && seen.at(-1).message_id === msgId,
  `realtime delivers adds, switches and removals (${seen.length})`);

const since = rows[0].updated_at;
await aiste.rpc('set_reaction', { p_message_id: msgId, p_emoji: '😂' });
const back = (await tomas.from('chat_reactions').select('message_id, user_id, emoji, updated_at').eq('channel_id', general.id).gt('updated_at', since)).data;
ok(back.some((r) => r.user_id === aisteId && r.emoji === '😂') && back.some((r) => r.user_id === tomasId && r.emoji === null),
  'backfill query returns changes since a time');

await aiste.removeChannel(ch);
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
