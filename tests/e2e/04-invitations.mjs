// E2E: Invitation links: create, preview (anon), accept, single use, revoke, limits.
// Runs against a freshly reset local stack (seed data); see tests/e2e/run.mjs.
import { createClient } from '@supabase/supabase-js';
const URL_ = (process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321'), KEY = (process.env.SUPABASE_PUBLISHABLE_KEY ?? 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH');
const mk = () => createClient(URL_, KEY, { auth: { persistSession: false, autoRefreshToken: false } });
let fails = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const CLUB = '11111111-1111-4111-8111-111111111111';

const aiste = mk(); await aiste.auth.signInWithPassword({ email: 'aiste@ganggang.local', password: 'password123' });
const { data: inv, error: e1 } = await aiste.rpc('create_invitation', { p_club_id: CLUB, p_name: 'Jonas', p_email: 'jonas@example.com' });
ok(!e1 && inv?.token?.length === 48, 'regular member creates invitation');
const { data: mine } = await aiste.from('invitations').select('id');
ok(mine?.length === 1, 'member sees own invitation');

const tomas = mk(); await tomas.auth.signInWithPassword({ email: 'tomas@ganggang.local', password: 'password123' });
const { data: others } = await tomas.from('invitations').select('id');
ok(others?.length === 0, "member cannot see others' invitations");
const { error: eRev } = await tomas.rpc('revoke_invitation', { p_invitation_id: inv.id });
ok(!!eRev, "member cannot revoke others' invitations");

const anon = mk();
const { data: pv } = await anon.rpc('get_invitation', { p_token: inv.token });
ok(pv?.status === 'valid' && pv?.club_name && pv?.inviter_first_name, `anonymous preview: ${JSON.stringify(pv)}`);
const { error: eAnonTbl } = await anon.from('invitations').select('id');
ok(!!eAnonTbl, 'anon cannot read invitations table');

const rnd = Math.random().toString(36).slice(2, 8);
const jonas = mk();
const { error: eSu } = await jonas.auth.signUp({ email: `jonas-${rnd}@example.com`, password: 'password123', options: { data: { full_name: 'Jonas Jonaitis', avatar_url: 'https://lh3.googleusercontent.com/a/test' } } });
ok(!eSu, 'new account created (stands in for first Google sign-in)');
const { data: c0 } = await jonas.from('clubs').select('id');
const { data: m0 } = await jonas.from('club_members').select('id');
ok(c0?.length === 0 && m0?.length === 0, 'new account has no access before redeeming');
const { error: eSel } = await jonas.rpc('create_invitation', { p_club_id: CLUB });
ok(!!eSel, 'outsider cannot create invitations');

const { data: joined, error: eAcc } = await jonas.rpc('accept_invitation_token', { p_token: inv.token });
ok(!eAcc && joined === CLUB, 'redeems invitation');
const { data: prof } = await jonas.from('profiles').select('first_name,last_name,avatar_url').eq('id', (await jonas.auth.getUser()).data.user.id).single();
ok(prof?.first_name === 'Jonas' && prof?.last_name === 'Jonaitis' && prof?.avatar_url?.startsWith('https://'), `profile from Google metadata: ${JSON.stringify(prof)}`);
const { data: c1 } = await jonas.from('club_members').select('user_id');
ok(c1?.length >= 4, 'new member now sees the club roster');
const { data: again } = await jonas.rpc('accept_invitation_token', { p_token: inv.token });
ok(again === CLUB, 'reopening the link as the same member is harmless');

const eve = mk(); await eve.auth.signUp({ email: `eve-${rnd}@example.com`, password: 'password123' });
const { error: eReuse } = await eve.rpc('accept_invitation_token', { p_token: inv.token });
ok(!!eReuse, `used link rejected for someone else: ${eReuse?.message}`);
const { data: pv2 } = await anon.rpc('get_invitation', { p_token: inv.token });
ok(pv2?.status === 'used', 'preview shows used');

const { data: inv2 } = await aiste.rpc('create_invitation', { p_club_id: CLUB, p_name: 'Temp' });
const { error: eR } = await aiste.rpc('revoke_invitation', { p_invitation_id: inv2.id });
const { error: eR2 } = await eve.rpc('accept_invitation_token', { p_token: inv2.token });
ok(!eR && !!eR2, 'revoked link cannot be used');

const admin = mk(); await admin.auth.signInWithPassword({ email: 'admin@ganggang.local', password: 'password123' });
const { data: all } = await admin.from('invitations').select('id');
ok(all?.length === 2, 'admin sees all club invitations');

console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
