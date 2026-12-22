// E2E: Polls in chat and on events, using the pages' own queries, plus realtime.
// Runs against a freshly reset local stack (seed data); see tests/e2e/run.mjs.
import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
const URL_ = (process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321'), KEY = (process.env.SUPABASE_PUBLISHABLE_KEY ?? 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH');
const mk = () => createClient(URL_, KEY, { auth: { persistSession: false, autoRefreshToken: false } });
let fails = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const CLUB = '11111111-1111-4111-8111-111111111111';
const POLL_SELECT = '*, options:poll_options(*), votes:poll_votes(option_id, user_id)';
const sign = async (who) => { const c = mk(); const r = await c.auth.signInWithPassword({ email: `${who}@ganggang.local`, password: 'password123' }); if (r.error) throw r.error; return c; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const admin = await sign('admin'), aiste = await sign('aiste'), tomas = await sign('tomas');
const aisteId = (await aiste.auth.getUser()).data.user.id;

// Seeded poll pinned in General, as the chat page loads it
const trips = (await tomas.from('chat_channels').select('*').eq('club_id', CLUB).eq('slug', 'general').single()).data;
const general = (await tomas.from('chat_channels').select('*').eq('club_id', CLUB).eq('slug', 'general').single()).data;
const pinned = await tomas.from('polls').select(POLL_SELECT).eq('channel_id', trips.id).is('resolved_at', null).order('created_at');
ok(!pinned.error && pinned.data.length === 1 && pinned.data[0].options.length === 3 && pinned.data[0].votes.length === 4,
  `open polls with options and votes (${pinned.error?.message ?? pinned.data.length})`);

// Live: Tomas watches club poll changes while Aistė creates and votes
let events = 0;
const ch = tomas.channel('polls-e2e')
  .on('postgres_changes', { event: '*', schema: 'public', table: 'polls', filter: `club_id=eq.${CLUB}` }, () => events++)
  .on('postgres_changes', { event: '*', schema: 'public', table: 'poll_votes', filter: `club_id=eq.${CLUB}` }, () => events++);
await new Promise((res) => ch.subscribe((s) => s === 'SUBSCRIBED' && res()));
await sleep(1500);

const reqId = crypto.randomUUID();
const input = { p_club_id: CLUB, p_request_id: reqId, p_channel_id: general.id, p_event_id: null,
  p_question: 'What time on Friday?', p_options: ['18:00', '19:00', '20:00'], p_closes_at: new Date(Date.now() + 86400e3).toISOString() };
const c1 = await aiste.rpc('create_poll', input);
ok(!c1.error, `member creates a chat poll (${c1.error?.message ?? 'ok'})`);
const c2 = await aiste.rpc('create_poll', input);
ok(!c2.error && c2.data.id === c1.data.id, 'retried create returns the same poll');
const pollId = c1.data.id;
const announce = (await tomas.from('chat_messages').select('body, payload').eq('channel_id', general.id).eq('kind', 'system').order('created_at', { ascending: false }).limit(1)).data[0];
ok(announce?.payload?.poll_id === pollId && announce.body.includes('started a poll'), 'a "started a poll" message links to the poll');
const notif = (await tomas.from('notifications').select('category, url').eq('dedupe_key', `poll:${pollId}`)).data;
ok(notif.length === 1 && notif[0].category === 'poll' && notif[0].url === '/chat/general', 'others get a "poll" notification');

const opts = (await aiste.from('polls').select(POLL_SELECT).eq('id', pollId).single()).data.options.sort((a, b) => a.position - b.position);
ok(!(await aiste.rpc('set_poll_vote', { p_option_id: opts[1].id, p_vote: true })).error, 'creator votes');
ok(!(await tomas.rpc('set_poll_vote', { p_option_id: opts[1].id, p_vote: true })).error, 'member votes');
ok(!(await tomas.rpc('set_poll_vote', { p_option_id: opts[2].id, p_vote: true })).error, 'and picks a second option');
ok(!(await tomas.rpc('add_poll_option', { p_poll_id: pollId, p_label: '21:00' })).error, 'member adds an option');
ok(!!(await tomas.rpc('add_poll_option', { p_poll_id: pollId, p_label: '19:00' })).error, 'duplicate option refused');
const direct = await tomas.from('poll_votes').insert({ option_id: opts[0].id, poll_id: pollId, club_id: CLUB, user_id: aisteId });
ok(!!direct.error, 'votes cannot be written directly');
ok(!!(await tomas.rpc('resolve_poll', { p_poll_id: pollId })).error, 'members cannot resolve others\' polls');

await sleep(2500);
ok(events >= 4, `realtime delivered poll changes (${events})`);

const now = (await tomas.from('polls').select(POLL_SELECT).eq('id', pollId).single()).data;
const count = (label) => { const o = now.options.find((x) => x.label === label); return now.votes.filter((v) => v.option_id === o.id).length; };
ok(now.options.length === 4 && count('19:00') === 2 && count('20:00') === 1, 'counts per option are right');

ok(!(await admin.rpc('resolve_poll', { p_poll_id: pollId })).error, 'admin resolves');
const closed = (await tomas.from('chat_messages').select('body').eq('channel_id', general.id).eq('kind', 'system').like('body', 'Poll closed:%')).data;
ok(closed.some((m) => m.body === 'Poll closed: What time on Friday? → 19:00 (2)'), 'result posted with the winner');
const stillPinned = (await tomas.from('polls').select('id').eq('channel_id', general.id).is('resolved_at', null)).data;
ok(!stillPinned.some((p) => p.id === pollId), 'resolved poll leaves the pinned bar');
ok(!!(await tomas.rpc('set_poll_vote', { p_option_id: opts[0].id, p_vote: true })).error, 'no votes after resolving');

// Event polls, as the event page loads them
const trip = (await admin.from('events').select('id, title').eq('club_id', CLUB).eq('category', 'trip').limit(1).single()).data;
ok(!!(await aiste.rpc('create_poll', { ...input, p_request_id: crypto.randomUUID(), p_channel_id: null, p_event_id: trip.id })).error,
  'members cannot add polls to someone else\'s event');
const ep = await admin.rpc('create_poll', { ...input, p_request_id: crypto.randomUUID(), p_channel_id: null, p_event_id: trip.id,
  p_question: 'What should we bring?', p_options: ['Snacks', 'Tea'], p_closes_at: null });
ok(!ep.error, `admin adds a poll to the event (${ep.error?.message ?? 'ok'})`);
const evPolls = await tomas.from('polls').select(POLL_SELECT).eq('event_id', trip.id).order('created_at', { ascending: false });
ok(!evPolls.error && evPolls.data.length === 1 && evPolls.data[0].options.length === 2, 'event page lists its polls');
const en = (await tomas.from('notifications').select('url').eq('dedupe_key', `poll:${ep.data.id}`)).data;
ok(en.length === 1 && en[0].url === `/events/${trip.id}`, 'event poll notification opens the event');

// Delete (cleans up its chat messages)
ok(!(await aiste.rpc('delete_poll', { p_poll_id: pollId })).error, 'creator deletes a poll');
const left = (await tomas.from('chat_messages').select('id').contains('payload', { poll_id: pollId })).data;
ok(left.length === 0, 'its chat messages are removed too');

await tomas.removeChannel(ch);
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
