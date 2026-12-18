// E2E: core access rules through the real API (auth, RLS, storage, hardening).
// Runs against a freshly reset local stack (seed data); see tests/e2e/run.mjs.
import { createClient } from '@supabase/supabase-js';

const URL_ = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321';
const KEY = process.env.SUPABASE_PUBLISHABLE_KEY ?? 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH';
const CLUB = '11111111-1111-4111-8111-111111111111';
const ADMIN = 'aaaaaaaa-0000-4000-8000-000000000001';
const AISTE = 'aaaaaaaa-0000-4000-8000-000000000002';
const TOMAS = 'aaaaaaaa-0000-4000-8000-000000000003';
const mk = () => createClient(URL_, KEY, { auth: { persistSession: false, autoRefreshToken: false } });
let fails = 0;
const ok = (c, m) => {
  console.log((c ? 'ok   ' : 'FAIL ') + m);
  if (!c) fails++;
};
const login = async (who) => {
  const c = mk();
  const { error } = await c.auth.signInWithPassword({ email: `${who}@ganggang.local`, password: 'password123' });
  if (error) throw new Error(`${who}: ${error.message}`);
  return c;
};

// Sign-in and visibility
const bad = await mk().auth.signInWithPassword({ email: 'admin@ganggang.local', password: 'nope' });
ok(!!bad.error, 'wrong password rejected');

const admin = await login('admin'), aiste = await login('aiste'), tomas = await login('tomas'), rasa = await login('rasa');
const roster = (await aiste.from('club_members').select('status')).data;
ok(roster?.length === 4, `member sees the roster (${roster?.length})`);
ok((await rasa.from('clubs').select('name')).data?.length === 1, 'paused member can still read the club');

const anon = await mk().from('profiles').select('*');
ok(!!anon.error || anon.data?.length === 0, 'anonymous cannot read profiles');

// A signed-in stranger (no membership) sees nothing.
const stranger = mk();
const su = await stranger.auth.signUp({ email: `stranger${Date.now()}@example.com`, password: 'password123' });
if (!su.error && su.data.session) {
  const tables = ['clubs', 'club_members', 'events', 'chat_messages', 'chat_channels', 'weekly_availability'];
  const seen = [];
  for (const t of tables) if ((await stranger.from(t).select('*').limit(1)).data?.length) seen.push(t);
  ok(seen.length === 0, `stranger without membership sees nothing (${seen.join(', ') || 'none'})`);
  const post = await stranger.rpc('send_message', {
    p_channel_id: (await admin.from('chat_channels').select('id').eq('slug', 'general').single()).data.id,
    p_body: 'hi',
    p_client_id: crypto.randomUUID(),
  });
  ok(!!post.error, 'stranger cannot post in chat');
} else {
  ok(true, `stranger sign-up not possible here (${su.error?.message ?? 'no session'})`);
}

// Privilege escalation
const promote = await aiste.from('club_members').update({ role: 'admin' }).eq('user_id', AISTE).select();
ok(!!promote.error || promote.data?.length === 0, 'member cannot promote themselves');
ok(!!(await aiste.rpc('bootstrap_club', { p_club_name: 'Evil', p_admin_email: 'aiste@ganggang.local' })).error,
  'member cannot call bootstrap_club');
const editOther = await aiste.from('profiles').update({ first_name: 'Hacked' }).eq('id', TOMAS).select();
ok(!!editOther.error || editOther.data?.length === 0, "member cannot edit someone else's profile");
const notif = await aiste.from('notifications').insert({ user_id: TOMAS, club_id: CLUB, category: 'announcement', title: 'x', dedupe_key: 'x' });
ok(!!notif.error, 'member cannot create notifications');
const settings = await aiste.from('club_settings').update({ schedule: {} }).eq('club_id', CLUB).select();
ok(!!settings.error || settings.data?.length === 0, 'member cannot change club settings');

// Hardening (Phase 5)
const makeAdmin = await admin.from('club_members').update({ role: 'admin' }).eq('user_id', TOMAS);
ok(!!makeAdmin.error, 'roles are fixed: even the admin cannot make someone an admin');
const leave = await admin.from('club_members').update({ status: 'former' }).eq('user_id', ADMIN);
ok(leave.error?.message?.includes('at least one active admin'), 'the only admin cannot remove themselves');
const badSchedule = await admin.from('club_settings').update({ schedule: { availability_open: { dow: 9, time: 'x' } } }).eq('club_id', CLUB);
ok(!!badSchedule.error, 'invalid schedule is refused');
const foreignAvatar = await aiste.from('profiles').update({ avatar_path: `${TOMAS}/x.jpg` }).eq('id', AISTE);
ok(!!foreignAvatar.error, "avatar path cannot point into someone else's folder");

// Avatars in storage
const png = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='),
  (c) => c.charCodeAt(0),
);
const own = await aiste.storage.from('avatars').upload(`${AISTE}/t${Date.now()}.png`, png, { contentType: 'image/png' });
ok(!own.error, `member uploads own avatar ${own.error?.message ?? ''}`);
const foreign = await aiste.storage.from('avatars').upload(`${ADMIN}/evil.png`, png, { contentType: 'image/png' });
ok(!!foreign.error, "member cannot write another's avatar folder");
const svg = await aiste.storage.from('avatars').upload(`${AISTE}/x.svg`, new TextEncoder().encode('<svg/>'), { contentType: 'image/svg+xml' });
ok(!!svg.error, 'SVG uploads are refused (only JPEG/PNG/WebP)');
const signed = await tomas.storage.from('avatars').createSignedUrl(own.data?.path ?? '', 60);
ok(!!signed.data?.signedUrl, "fellow member can read a member's avatar");

// Removal cuts access; restoring brings it back
ok(!(await admin.from('club_members').update({ status: 'former' }).eq('user_id', TOMAS)).error, 'admin removes a member');
ok((await tomas.from('clubs').select('id')).data?.length === 0, 'removed member loses access');
await admin.from('club_members').update({ status: 'active' }).eq('user_id', TOMAS);
ok((await tomas.from('clubs').select('id')).data?.length === 1, 'restored member regains access');

console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
