// Exercise the same named arguments and omitted defaults as the browser over
// PostgREST. The database treats the backup and envelope as opaque fixtures.
// Web tests cover opening real messages and recovering the signing keys.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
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
const send = (room, audience) =>
  sender.rpc('send_sealed_message', {
    p_channel_id: room.id,
    p_client_id: randomUUID(),
    p_envelope: 'header.envelope.signature',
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
console.log('ok   Key replacement needs proof from the previous registration');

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
