// Exercise the same named arguments and omitted defaults as the browser over
// PostgREST. The database treats the backup and envelope as opaque fixtures.
// Web tests cover opening real messages and recovering the signing keys.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { registration } from './sealed-fixtures.mjs';
import { createClient } from '@supabase/supabase-js';

const url = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321';
assert.ok(
  ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname),
  'Use a fresh local Supabase stack for these disposable identities',
);
const key =
  process.env.SUPABASE_PUBLISHABLE_KEY ?? 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH';
const club = '11111111-1111-4111-8111-111111111111';
async function login(name) {
  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await client.auth.signInWithPassword({
    email: name + '@ganggang.local',
    password: 'password123',
  });
  assert.ifError(error);
  return { client, id: data.user.id };
}

const { client: admin } = await login('admin');
// Earlier chat suites have already enrolled the demo accounts.
async function join() {
  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: invite } = await admin
    .rpc('create_invitation', { p_club_id: club, p_name: 'Chat fixture' })
    .throwOnError();
  const { data, error } = await client.auth.signUp({
    email: 'chat-' + randomUUID() + '@example.com',
    password: 'password123',
  });
  assert.ifError(error);
  await client.rpc('accept_invitation_token', { p_token: invite.token }).throwOnError();
  return { client, id: data.user.id };
}
const { client: sender, id } = await join();
const { client: peer, id: peerId } = await join();
const { data: group } = await sender
  .from('chat_channels')
  .select('id')
  .eq('club_id', club)
  .eq('slug', 'general')
  .single()
  .throwOnError();
const { data: dm } = await sender
  .rpc('open_direct_chat', { p_club_id: club, p_user_id: peerId })
  .throwOnError();
const roster = async (room) =>
  (await sender.rpc('chat_key_roster', { p_channel_id: room.id }).throwOnError()).data;
const send = (room, audience, envelope = 'header.envelope.signature') =>
  sender.rpc('send_sealed_message', {
    p_channel_id: room.id,
    p_client_id: randomUUID(),
    p_envelope: envelope,
    p_roster: audience,
    p_deadline: new Date(Date.now() + 60000).toISOString(),
  });
const mode = (client, required) =>
  client.rpc('set_channel_sealed_only', {
    p_channel_id: group.id,
    p_sealed_only: required,
  });

const backup = async () => (await sender.rpc('chat_key_backup').throwOnError()).data;
assert.equal(await backup(), null);
const first = registration();
await sender.rpc('chat_key_set', first.args).throwOnError();
// A second phone can only discover the existing registration and restore it.
assert.equal((await sender.rpc('chat_key_set', registration().args)).error?.code, 'P7503');
assert.deepEqual(await backup(), { keys: first.args.p_keys, backup: first.args.p_backup });
assert.equal((await peer.rpc('chat_key_backup').throwOnError()).data, null);
console.log('ok   First registration is account-specific and a second device cannot overwrite it');
const before = await roster(group);
assert.deepEqual(before[id], first.args.p_keys);
assert.equal(before[peerId], null);
await send(group, before).throwOnError();
assert.equal((await send(dm, await roster(dm))).error?.code, 'P7502');
await peer.rpc('chat_key_set', registration().args).throwOnError();
assert.equal((await send(group, before)).error?.code, 'P7502');
await send(dm, await roster(dm)).throwOnError();
console.log('ok   Partial group, stale roster and direct chat registration');

// Backfill a pre-enrollment message. Compact wrappers are opaque to PostgREST.
const payload = JSON.stringify({
  body: 'opaque',
  boxes: { recipients: [id, peerId].map((user) => ({ header: { user } })) },
});
const digest = createHash('sha256').update(payload).digest('base64url');
const { data: old } = await send(
  dm,
  await roster(dm),
  'header.' + Buffer.from(payload).toString('base64url') + '.signature',
).throwOnError();
const historyStatus = async (client) =>
  (await client.rpc('chat_history_status').throwOnError()).data;
assert.equal(await historyStatus(sender), null);
const setup = {
  p_keys: first.args.p_keys,
  p_credential: randomUUID(),
  p_consent: 'signed.consent.' + 'a'.repeat(86),
  p_wrapped: first.args.p_backup,
  p_recovery: first.args.p_backup,
  p_rotation_secret: first.secret,
};
const enable = (request) => sender.rpc('chat_history_enable', request);
assert.equal((await enable({ ...setup, p_recovery: 'plain' })).error?.code, '22023');
const candidates = [setup, { ...setup, p_credential: randomUUID() }];
const competing = await Promise.all(candidates.map(enable));
const winner = candidates[competing.findIndex((response) => !response.error)];
assert.ok(winner);
assert.deepEqual(
  competing.filter((response) => response.error).map((response) => response.error.code),
  ['P7503'],
);
await enable(winner).throwOnError();
assert.deepEqual(await historyStatus(sender), {
  version: 1,
  credential: winner.p_credential,
  wrapped: setup.p_wrapped,
  recovery: setup.p_recovery,
  consent: setup.p_consent,
});
assert.equal(await historyStatus(peer), null);
const missing = async () =>
  (await sender.rpc('chat_history_missing', { p_limit: 25 }).throwOnError()).data;
const rows = await missing();
assert.equal(rows.length, 1);
assert.equal(rows[0].digest, digest);
assert.deepEqual(rows[0].payload, old.payload);
assert.equal(rows[0].id, old.id);
const proof = createHash('sha256')
  .update('ganggang-history-write-v1:' + first.secret)
  .digest('hex');
const put = (wrapped) =>
  sender.rpc('chat_history_put', {
    p_items: [{ id: old.id, digest, wrapped }],
    p_keys: first.args.p_keys,
    p_proof: proof,
  });
const get = async (client) =>
  (
    await client
      .rpc('chat_history_get', {
        p_message_id: old.id,
        p_digest: digest,
      })
      .throwOnError()
  ).data;
const wraps = ['first', 'second'].map(
  (value) => 'header.key.abcdefghijklmnop.' + value + '.abcdefghijklmnopqrstuv',
);
assert.equal((await put('plain')).error?.code, '22023');
for (const result of await Promise.all(wraps.map((wrap) => put(wrap).throwOnError()))) {
  assert.deepEqual(result.data, [digest]);
}
const stored = await get(sender);
assert.ok(wraps.includes(stored));
await put(wraps.find((wrap) => wrap !== stored)).throwOnError();
assert.equal(await get(sender), stored);
assert.equal(await get(peer), null);
assert.deepEqual(await missing(), []);
console.log('ok   Concurrent recovery setup, owner-only backfill and immutable retries');

// Exercise the exact client RPC arguments against the local PostgREST schema.
// Public-package signature verification is covered by the browser tests.
const audience = await roster(dm);
const publish = async (client, user) => {
  const request = {
    p_device: randomUUID(),
    p_keys: audience[user],
    p_packages: [{ id: randomUUID(), signed: 'header.package.signature' }],
  };
  const { data } = await client.rpc('chat_device_keys', request).throwOnError();
  assert.equal(data.remaining, 1);
  return request;
};
const phone = await publish(sender, id);
const tablet = await publish(peer, peerId);
const ready = async () =>
  (await sender.rpc('chat_delivery_status', { p_channel_id: dm.id }).throwOnError()).data;
assert.deepEqual(await ready(), { [id]: true, [peerId]: true });
const claimClient = randomUUID();
const claim = (request = randomUUID()) =>
  sender.rpc('chat_claim_keys', {
    p_channel_id: dm.id,
    p_roster: audience,
    p_users: [id, peerId],
    p_client_id: claimClient,
    p_request_id: request,
  });
const requestId = randomUUID();
const { data: devices } = await claim(requestId).throwOnError();
assert.deepEqual((await claim(requestId).throwOnError()).data, devices);
assert.equal(devices.length, 2);
for (const [user, request] of [[id, phone], [peerId, tablet]]) {
  assert.deepEqual(devices.find((row) => row.user === user), {
    user,
    device: request.p_device,
    ...request.p_packages[0],
    ...(user === id ? { consent: setup.p_consent } : {}),
  });
}
assert.equal((await claim()).error?.code, 'P7505');
await sender.rpc('chat_remove_device', { p_device: phone.p_device }).throwOnError();
assert.equal((await sender.rpc('chat_device_keys', phone)).error?.code, 'P7506');
console.log('ok   One-use chat delivery, exhaustion and retirement of a signed-out device');

const next = { ...registration().args, p_expected: first.args.p_keys };
assert.equal((await sender.rpc('chat_key_set', next)).error?.code, '42501');
await sender.rpc('chat_key_set', { ...next, p_rotation_secret: first.secret }).throwOnError();
assert.deepEqual((await roster(group))[id], next.p_keys);
assert.equal(await historyStatus(sender), null);
assert.equal(await get(sender), null);
assert.equal((await enable(winner)).error?.code, 'P7503');
assert.equal((await put(stored)).error?.code, '42501');
console.log('ok   Key replacement needs proof and retires recovery credentials and stale writes');

assert.equal((await mode(sender, false)).error?.code, 'PGRST202');
const { data: current } = await admin
  .from('chat_channels')
  .select('sealed_only')
  .eq('id', group.id)
  .single()
  .throwOnError();
assert.equal(current.sealed_only, true);
assert.equal(dm.sealed_only, true);
assert.equal((await mode(admin, false)).error?.code, 'PGRST202');
for (const room of [group, dm]) {
  const { error } = await sender.rpc('send_message', { p_channel_id: room.id, p_body: 'legacy' });
  assert.equal(error?.code, '42501');
  await send(room, await roster(room)).throwOnError();
}
console.log('ok   Direct and group chats require encrypted messages automatically, even for admins');
