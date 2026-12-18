// E2E: nicknames and the member profile page's query.
// Runs against a freshly reset local stack (seed data); see tests/e2e/run.mjs.
import { createClient } from '@supabase/supabase-js';
const URL_ = (process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321'), KEY = (process.env.SUPABASE_PUBLISHABLE_KEY ?? 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH');
const mk = () => createClient(URL_, KEY, { auth: { persistSession: false, autoRefreshToken: false } });
let fails = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const CLUB = '11111111-1111-4111-8111-111111111111';
const sign = async (who) => { const c = mk(); const r = await c.auth.signInWithPassword({ email: `${who}@ganggang.local`, password: 'password123' }); if (r.error) throw r.error; return c; };
const PROFILE_Q = 'id, user_id, role, status, member_since, profile:profiles!club_members_user_id_fkey(first_name, last_name, nickname, email, avatar_path, avatar_url, birthday)';

const aiste = await sign('aiste'), tomas = await sign('tomas');
const tomasId = (await tomas.auth.getUser()).data.user.id;

const before = await aiste.from('club_members').select(PROFILE_Q).eq('club_id', CLUB).eq('user_id', tomasId).maybeSingle();
ok(!before.error && before.data?.profile.first_name === 'Tomas' && before.data.member_since, `member profile query (${before.error?.message ?? 'ok'})`);

ok(!(await aiste.rpc('set_nickname', { p_user_id: tomasId, p_nickname: ' Tomukas ' })).error, 'a member sets another member\'s nickname');
const seen = (await tomas.from('profiles').select('nickname').eq('id', tomasId).single()).data;
ok(seen.nickname === 'Tomukas', 'they see their new nickname');
const direct = await aiste.from('profiles').update({ nickname: 'Nope' }).eq('id', tomasId).select();
ok(!!direct.error, 'nicknames cannot be written directly');

const outsider = createClient(URL_, KEY, { auth: { persistSession: false } });
ok(!!(await outsider.rpc('set_nickname', { p_user_id: tomasId, p_nickname: 'Anon' })).error, 'signed-out callers are refused');

ok(!(await tomas.rpc('set_nickname', { p_user_id: tomasId, p_nickname: '' })).error, 'members clear their own nickname');
ok((await aiste.from('profiles').select('nickname').eq('id', tomasId).single()).data.nickname === null, 'cleared nickname is null');

console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
