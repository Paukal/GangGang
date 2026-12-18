// E2E: Events, RSVP, Monthly Table topics and realtime, using the pages' own queries.
// Runs against a freshly reset local stack (seed data); see tests/e2e/run.mjs.
import { createClient } from '@supabase/supabase-js';
const URL_ = (process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321'), KEY = (process.env.SUPABASE_PUBLISHABLE_KEY ?? 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH');
const mk = () => createClient(URL_, KEY, { auth: { persistSession: false, autoRefreshToken: false } });
let fails = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const CLUB = '11111111-1111-4111-8111-111111111111';
const PROFILE = 'first_name, last_name, email, avatar_path, avatar_url';
const EVENT_SELECT = `*, organizer:profiles!events_organizer_id_fkey(${PROFILE}), host:profiles!events_host_id_fkey(${PROFILE}), attendance:event_attendance(user_id, rsvp)`;
const login = async (who) => { const c = mk(); const { error } = await c.auth.signInWithPassword({ email: `${who}@ganggang.local`, password: 'password123' }); if (error) throw error; return c; };

const aiste = await login('aiste'), tomas = await login('tomas'), admin = await login('admin'), rasa = await login('rasa');
const week = (await aiste.rpc('ensure_current_week', { p_club_id: CLUB })).data;
const asg = (await aiste.from('organizer_assignments').select('user_id').eq('week_id', week.id).single()).data;
const aisteId = (await aiste.auth.getUser()).data.user.id;
ok(asg.user_id === aisteId, 'Aistė organizes this week');

// list queries as the pages run them
const up = await tomas.from('events').select(EVENT_SELECT).eq('club_id', CLUB).gte('starts_at', new Date(Date.now() - 4 * 3600e3).toISOString()).order('starts_at');
ok(!up.error && up.data.length === 2 && up.data[1].host?.first_name, `upcoming list with organizer/host joins (${up.error?.message ?? up.data.length})`);
const past = await tomas.from('events').select(EVENT_SELECT).eq('club_id', CLUB).lt('starts_at', new Date().toISOString()).order('starts_at', { ascending: false });
ok(!past.error && past.data.length === 2, 'past list');
const mts = await tomas.from('events').select(`${EVENT_SELECT}, topics:discussion_topics(id, title, selected)`).eq('club_id', CLUB).eq('category', 'monthly_table');
ok(!mts.error && mts.data.some((e) => e.topics.filter((t) => t.selected).length === 2), 'Monthly Table archive with selected topics');

// Live updates: Tomas watches attendance of a new event
const sunday = new Date(Date.parse(week.closes_at) - 3 * 3600e3);
const startsAt = new Date(Math.max(Date.now() + 3600e3, Math.min(sunday.getTime(), Date.now() + 2 * 86400e3))).toISOString();
const reqId = crypto.randomUUID();
const input = { p_club_id: CLUB, p_request_id: reqId, p_category: 'weekly', p_title: 'Karaoke', p_description: 'Sing!', p_starts_at: startsAt, p_ends_at: null, p_location: 'Old Town', p_external_url: null, p_host_id: null };
const c1 = await aiste.rpc('create_event', input);
const c2 = await aiste.rpc('create_event', input);
ok(!c1.error && c1.data.id === c2.data?.id, `organizer creates event; retry returns same (${c1.error?.message ?? 'ok'})`);
const evId = c1.data.id;
const n = (await tomas.from('notifications').select('title').eq('url', `/events/${evId}`)).data;
ok(n.length === 1 && n[0].title === 'New event: Karaoke', 'Tomas got the new-event notification');

let rt = 0;
const ch = tomas.channel('t').on('postgres_changes', { event: '*', schema: 'public', table: 'event_attendance', filter: `event_id=eq.${evId}` }, () => rt++);
await new Promise((r) => ch.subscribe((s) => s === 'SUBSCRIBED' && r()));
await new Promise((r) => setTimeout(r, 3000));
ok(!(await admin.rpc('set_rsvp', { p_event_id: evId, p_rsvp: 'attending' })).error, 'admin RSVPs');
ok(!(await rasa.rpc('set_rsvp', { p_event_id: evId, p_rsvp: 'maybe' })).error, 'paused member can still RSVP');
await new Promise((r) => setTimeout(r, 2000));
ok(rt >= 2, `Tomas sees RSVPs live (${rt} events)`);
await tomas.removeChannel(ch);

const det = await tomas.from('events').select(EVENT_SELECT).eq('id', evId).maybeSingle();
ok(det.data?.attendance.length === 3 && det.data.organizer.first_name === 'Aistė', 'detail shows organizer and 3 RSVPs');

ok(!!(await tomas.rpc('update_event', { p_event_id: evId, p_category: 'weekly', p_title: 'x', p_description: '', p_starts_at: startsAt, p_ends_at: null, p_location: '', p_external_url: null, p_host_id: null })).error, 'Tomas cannot edit Aistė’s event');
ok(!!(await tomas.rpc('cancel_event', { p_event_id: evId, p_reason: null })).error, 'Tomas cannot cancel it');
ok(!!(await tomas.from('events').update({ title: 'hacked' }).eq('id', evId)).error, 'direct table updates are refused');
ok(!(await aiste.rpc('update_event', { p_event_id: evId, p_category: 'weekly', p_title: 'Karaoke night', p_description: 'Sing!', p_starts_at: startsAt, p_ends_at: null, p_location: 'Uptown', p_external_url: null, p_host_id: null })).error, 'Aistė changes the location');
const upd = (await admin.from('notifications').select('title').like('dedupe_key', `event_updated:${evId}:%`)).data;
ok(upd.length === 1, 'admin notified about the change');

// Topics on the upcoming Monthly Table (host Tomas)
const mt = up.data.find((e) => e.category === 'monthly_table');
const p1 = await aiste.rpc('propose_topic', { p_event_id: mt.id, p_title: 'Travel stories', p_details: '' });
ok(!p1.error, 'member proposes a topic');
ok(!(await admin.rpc('set_topic_vote', { p_topic_id: p1.data.id, p_vote: true })).error, 'admin votes');
const topics = await admin.from('discussion_topics').select(`*, proposer:profiles!discussion_topics_proposed_by_fkey(${PROFILE}), votes:discussion_topic_votes(user_id)`).eq('event_id', mt.id);
ok(!topics.error && topics.data.find((t) => t.id === p1.data.id)?.votes.length === 2, 'topics query with proposer and votes');
ok(!!(await aiste.rpc('select_topic', { p_topic_id: p1.data.id, p_selected: true })).error, 'non-host cannot select');
ok(!(await tomas.rpc('select_topic', { p_topic_id: p1.data.id, p_selected: true })).error, 'host selects');
ok(!(await tomas.rpc('update_event', { p_event_id: mt.id, p_category: 'monthly_table', p_title: 'Monthly Table', p_description: 'Updated by host', p_starts_at: mt.starts_at, p_ends_at: mt.ends_at, p_location: mt.location, p_external_url: null, p_host_id: mt.host_id })).error, 'host can edit their Monthly Table');

ok(!(await aiste.rpc('cancel_event', { p_event_id: evId, p_reason: 'Venue closed' })).error, 'organizer cancels');
const cn = (await tomas.from('notifications').select('title, body').eq('dedupe_key', `event_cancelled:${evId}`)).data;
ok(cn.length === 1 && cn[0].body.includes('Venue closed'), 'cancellation notification includes the reason');

console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
