// Reuse the local seed accounts. SQL sets up and removes an isolated test club.
// All event and membership operations below go through the ordinary app API.
import assert from 'node:assert/strict';
import pg from 'pg';
import { createClient } from '@supabase/supabase-js';

const url = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321';
const connectionString =
  process.env.SUPABASE_DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
for (const endpoint of [url, connectionString])
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(new URL(endpoint).hostname));
const key =
  process.env.SUPABASE_PUBLISHABLE_KEY ?? 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH';
const club = crypto.randomUUID();

async function login(name) {
  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const result = await client.auth.signInWithPassword({
    email: name + '@ganggang.local',
    password: 'password123',
  });
  assert.ifError(result.error);
  return { client, id: result.data.user.id };
}

const { client: admin, id: adminId } = await login('admin');
const { client: member, id: memberId } = await login('aiste');
const { client: organizer, id } = await login('tomas');
const db = new pg.Client({ connectionString });
await db.connect();
try {
  await db.query("insert into public.clubs(id, name) values ($1, 'Membership changes')", [club]);
  await db.query('insert into public.club_settings(club_id) values ($1)', [club]);
  await db.query(
    `insert into public.club_members(club_id, user_id, role, status) values
       ($1, $2, 'admin', 'active'), ($1, $3, 'admin', 'active'), ($1, $4, 'member', 'active')`,
    [club, adminId, id, memberId],
  );
  const fields = {
    p_category: 'other',
    p_title: 'Dinner',
    p_description: '',
    p_location: 'Club room',
    p_starts_at: new Date(Date.now() + 86400000).toISOString(),
    p_ends_at: null,
    p_external_url: null,
    p_host_id: null,
  };
  const { data: event } = await organizer
    .rpc('create_event', {
      ...fields,
      p_request_id: crypto.randomUUID(),
      p_club_id: club,
    })
    .throwOnError();
  assert.equal(event.organizer_id, id);
  const { data: removed } = await admin
    .from('club_members')
    .update({ status: 'former' })
    .eq('club_id', club)
    .eq('user_id', id)
    .select('status')
    .single()
    .throwOnError();
  assert.equal(removed.status, 'former');
  const edit = await organizer.rpc('update_event', {
    ...fields,
    p_event_id: event.id,
    p_title: 'Changed',
  });
  const cancel = await organizer.rpc('cancel_event', { p_event_id: event.id, p_reason: null });
  assert.equal(edit.error?.code, '42501');
  assert.equal(cancel.error?.code, '42501');
  const { data: unchanged } = await admin
    .from('events')
    .select('title,status')
    .eq('id', event.id)
    .single()
    .throwOnError();
  assert.deepEqual(unchanged, { title: 'Dinner', status: 'scheduled' });
  console.log('ok   Removal revokes both event edits and cancellation during an existing session');

  const { data: invite } = await member
    .rpc('create_invitation', { p_club_id: club })
    .throwOnError();
  await organizer.rpc('accept_invitation_token', { p_token: invite.token }).throwOnError();
  const { data: restored } = await organizer
    .from('club_members')
    .select('status,role')
    .eq('club_id', club)
    .eq('user_id', id)
    .single()
    .throwOnError();
  assert.deepEqual(restored, { status: 'active', role: 'member' });
  console.log('ok   Ordinary invitation restores membership without administrator privileges');
} finally {
  try {
    await db.query('delete from public.clubs where id = $1', [club]);
  } finally {
    await db.end();
  }
}
