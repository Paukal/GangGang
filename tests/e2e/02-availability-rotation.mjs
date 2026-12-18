// E2E: Availability, mood, weekly summary and organizer rotation, using the pages' own queries.
// Runs against a freshly reset local stack (seed data); see tests/e2e/run.mjs.
import { createClient } from '@supabase/supabase-js';

const URL = (process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321');
const KEY = (process.env.SUPABASE_PUBLISHABLE_KEY ?? 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH');
const CLUB = '11111111-1111-4111-8111-111111111111';
const PROFILE = 'first_name, last_name, email, avatar_path';
let failures = 0;
const check = (name, ok, extra = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
};
async function login(email) {
  const c = createClient(URL, KEY, { auth: { persistSession: false } });
  const { error } = await c.auth.signInWithPassword({ email, password: 'password123' });
  if (error) throw error;
  return c;
}
const admin = await login('admin@ganggang.local');
const aiste = await login('aiste@ganggang.local');
const tomas = await login('tomas@ganggang.local');

// Dashboard / availability load
const { data: week, error: wErr } = await admin.rpc('ensure_current_week', { p_club_id: CLUB });
check('ensure_current_week', !!week?.id, wErr?.message);

const { data: asg, error: aErr } = await admin
  .from('organizer_assignments')
  .select(`*, week:weeks(week_start, closes_at), profile:profiles!organizer_assignments_user_id_fkey(${PROFILE})`)
  .eq('week_id', week.id).maybeSingle();
check('current organizer is Aistė (rotation after Admin)', asg?.profile?.first_name === 'Aistė', aErr?.message ?? asg?.profile?.first_name);

const { data: summary } = await admin.rpc('week_summary', { p_week_id: week.id });
check('summary: 2 of 4 responded, best Wed+Fri', summary?.submitted_count === 2 && JSON.stringify(summary.top_days) === '[3,5]',
  `${summary?.submitted_count} / ${JSON.stringify(summary?.top_days)}`);

const { data: adminMoods } = await admin.from('weekly_moods').select('*').eq('week_id', week.id);
check("admin sees Aistė's mood but not Tomas's hidden one", adminMoods?.length === 1, `${adminMoods?.length} rows`);

// Rotation page queries
const { data: rot, error: rErr } = await aiste.from('organizer_rotation')
  .select(`*, profile:profiles(${PROFILE})`).eq('club_id', CLUB).order('position');
check('rotation list with profiles', rot?.length === 4 && rot[0].profile.first_name === 'Admin', rErr?.message);

const { data: hist, error: hErr } = await aiste.from('organizer_assignments')
  .select(`*, week:weeks!inner(week_start, closes_at), profile:profiles!organizer_assignments_user_id_fkey(${PROFILE})`)
  .eq('club_id', CLUB).order('week(week_start)', { ascending: false }).limit(20);
check('history ordered newest first', hist?.length === 2 && hist[0].week.week_start > hist[1].week.week_start,
  hErr?.message ?? hist?.map((h) => h.week.week_start).join(','));

const { data: prev, error: pErr } = await aiste.rpc('preview_rotation', { p_club_id: CLUB, p_count: 4 });
check('preview: Tomas, Admin, Aistė, Tomas (Rasa paused)',
  prev?.length === 4 && prev.map((p) => p.user_id.slice(-1)).join('') === '3123', pErr?.message ?? JSON.stringify(prev));

// Realtime: Tomas listens, Admin submits
let realtimeHits = 0;
let subscribed;
const ready = new Promise((r) => (subscribed = r));
const channel = tomas.channel(`week:${week.id}`)
  .on('postgres_changes', { event: '*', schema: 'public', table: 'weekly_availability', filter: `week_id=eq.${week.id}` }, () => realtimeHits++)
  .subscribe((status) => status === 'SUBSCRIBED' && subscribed());
await Promise.race([ready, new Promise((r) => setTimeout(r, 10000))]);
await new Promise((r) => setTimeout(r, 3000));

const days = ['available', 'maybe', 'available', 'unavailable', 'available', 'available', 'unavailable']
  .map((state, i) => ({ day: i + 1, state }));
const { error: sErr } = await admin.rpc('submit_week', { p_week_id: week.id, p_days: days, p_mood: 5, p_mood_comment: 'Hi', p_mood_visible: true });
check('admin submits week', !sErr, sErr?.message);

await new Promise((r) => setTimeout(r, 2500));
check('realtime: other member receives change events', realtimeHits > 0, `${realtimeHits} events`);
await tomas.removeChannel(channel);

const { data: summary2 } = await tomas.rpc('week_summary', { p_week_id: week.id });
check('summary updates: 3 responded, Wed+Fri top with 3 each', summary2?.submitted_count === 3 && summary2.days[2].available === 3 && summary2.days[4].available === 3,
  `${summary2?.submitted_count} / ${JSON.stringify(summary2?.top_days)}`);

// Organizer actions
const { error: reqErr } = await tomas.rpc('request_organizer_replacement', { p_week_id: week.id, p_note: 'x' });
check('non-organizer cannot request replacement', !!reqErr);
const { error: req2 } = await aiste.rpc('request_organizer_replacement', { p_week_id: week.id, p_note: 'Travelling' });
check('organizer requests replacement', !req2, req2?.message);
const { error: take } = await tomas.rpc('take_over_organizer', { p_week_id: week.id });
check('member takes over', !take, take?.message);
const { error: ov } = await aiste.rpc('override_organizer', { p_week_id: week.id, p_user_id: CLUB });
check('member cannot override', !!ov);
const { error: ov2 } = await admin.rpc('override_organizer', { p_week_id: week.id, p_user_id: 'aaaaaaaa-0000-4000-8000-000000000002' });
check('admin overrides back to Aistė', !ov2, ov2?.message);

const { data: notes } = await aiste.from('notifications').select('category, title').order('created_at');
check('notifications visible to recipient', (notes?.length ?? 0) > 0, notes?.map((n) => n.category).join(', '));
const { data: others } = await aiste.from('notifications').select('user_id');
check('only own notifications visible', others?.every((n) => n.user_id === 'aaaaaaaa-0000-4000-8000-000000000002'));

const order = rot.map((r) => r.user_id).reverse();
const { error: oErr } = await aiste.rpc('set_rotation_order', { p_club_id: CLUB, p_user_ids: order });
check('member cannot reorder rotation', !!oErr);
const { error: oErr2 } = await admin.rpc('set_rotation_order', { p_club_id: CLUB, p_user_ids: order.slice(1) });
check('reorder must include everyone', !!oErr2);
const { error: oErr3 } = await admin.rpc('set_rotation_order', { p_club_id: CLUB, p_user_ids: rot.map((r) => r.user_id) });
check('admin reorders rotation', !oErr3, oErr3?.message);
const { data: elig, error: eErr } = await aiste.from('organizer_rotation').update({ eligible: false })
  .eq('club_id', CLUB).eq('user_id', 'aaaaaaaa-0000-4000-8000-000000000003').select();
check('member cannot change eligibility', !!eErr || elig?.length === 0);

console.log(`\n${failures === 0 ? 'ALL PASSED' : failures + ' FAILED'}`);
process.exit(failures ? 1 : 0);
