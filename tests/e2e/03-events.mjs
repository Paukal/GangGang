// E2E: Events, RSVP, pinned events and realtime, using the pages' own queries.
// Runs against a freshly reset local stack (seed data); see tests/e2e/run.mjs.
import { createClient } from '@supabase/supabase-js';
const URL_ = (process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321'), KEY = (process.env.SUPABASE_PUBLISHABLE_KEY ?? 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH');
const mk = () => createClient(URL_, KEY, { auth: { persistSession: false, autoRefreshToken: false } });
let fails = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const CLUB = '11111111-1111-4111-8111-111111111111';
const PROFILE = 'first_name, last_name, email, avatar_path, avatar_url';
const EVENT_SELECT = `*, organizer:profiles!events_organizer_id_fkey(${PROFILE}), attendance:event_attendance(user_id, rsvp)`;
const login = async (who) => { const c = mk(); const { error } = await c.auth.signInWithPassword({ email: `${who}@ganggang.local`, password: 'password123' }); if (error) throw error; return c; };

const aiste = await login('aiste'), tomas = await login('tomas'), admin = await login('admin'), rasa = await login('rasa');
const week = (await aiste.rpc('ensure_current_week', { p_club_id: CLUB })).data;
const asg = (await aiste.from('organizer_assignments').select('user_id').eq('week_id', week.id).single()).data;
const aisteId = (await aiste.auth.getUser()).data.user.id;
ok(asg.user_id === aisteId, 'Aistė organizes this week');

// list queries as the pages run them
const now = Date.now();
const ends = (op) => `ends_at.${op}.${new Date(now).toISOString()},and(ends_at.is.null,starts_at.${op}.${new Date(now - 4 * 3600e3).toISOString()})`;
const up = await tomas.from('events').select(EVENT_SELECT).eq('club_id', CLUB).or(ends('gt')).order('starts_at').order('id');
ok(!up.error && up.data.length === 2 && up.data[1].organizer?.first_name, `upcoming list with organizer join (${up.error?.message ?? up.data.length})`);
const past = await tomas.from('events').select(EVENT_SELECT).eq('club_id', CLUB).or(ends('lte')).order('starts_at', { ascending: false }).order('id', { ascending: false });
ok(!past.error && past.data.length === 1, 'past list');

const last = past.data[0];
const more = await tomas.from('events').select('id').eq('club_id', CLUB)
  .or(`and(or(${ends('lte')}),or(starts_at.lt.${last.starts_at},and(starts_at.eq.${last.starts_at},id.lt.${last.id})))`)
  .order('starts_at', {ascending:false}).order('id', {ascending:false});
ok(!more.error && more.data.length === 0, 'past event cursor excludes the last row');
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

// Pinned events (admin only), read with the Home screen's query
const homePinned = () => tomas.from('events').select(EVENT_SELECT).eq('club_id', CLUB).eq('pinned', true).eq('status', 'scheduled')
  .or(ends('gt')).order('starts_at').order('id');
const trip = up.data.find((e) => e.category === 'trip');
ok((await homePinned()).data.length === 0, 'nothing is pinned at first');
ok(!!(await aiste.rpc('set_event_pinned', { p_event_id: evId, p_pinned: true })).error, 'the organizer cannot pin');
const direct = await admin.from('events').update({ pinned: true }).eq('id', trip.id).select();
ok(!!direct.error || !direct.data?.length, 'pinning with a direct update is refused');
ok(!(await admin.rpc('set_event_pinned', { p_event_id: trip.id, p_pinned: true })).error, 'admin pins the trip');
const hp = await homePinned();
ok(!hp.error && hp.data.length === 1 && hp.data[0].id === trip.id, 'members see the pinned trip on Home');
const mtCreate = await admin.rpc('create_event', { ...input, p_request_id: crypto.randomUUID(), p_category: 'monthly_table' });
ok(mtCreate.error?.message?.includes('no longer available'), 'Monthly Table events cannot be created');

ok(!(await aiste.rpc('cancel_event', { p_event_id: evId, p_reason: 'Venue closed' })).error, 'organizer cancels');
const cn = (await tomas.from('notifications').select('title, body').eq('dedupe_key', `event_cancelled:${evId}`)).data;
ok(cn.length === 1 && cn[0].body.includes('Venue closed'), 'cancellation notification includes the reason');

console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
