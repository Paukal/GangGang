// These PostgREST fixtures exercise routing, authorization and storage using
// opaque envelopes. Web tests cover cryptographic sealing and opening.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';

assert.ok(
  ['localhost', '127.0.0.1', '[::1]'].includes(
    new URL(process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321').hostname,
  ),
  'Only use disposable local users for chat fixture registrations',
);

export function registration() {
  const publicKey = () =>
    generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({
      format: 'jwk',
    });
  const secret = randomBytes(32).toString('base64url');
  return {
    secret,
    args: {
      p_keys: { enc: publicKey(), sig: publicKey() },
      p_backup: 'header..abcdefghijklmnop.ciphertext.abcdefghijklmnopqrstuv',
      p_rotation_hash: createHash('sha256').update(secret).digest('hex'),
    },
  };
}

export async function enroll(client) {
  if (!(await client.rpc('chat_key_backup').throwOnError()).data) {
    await client.rpc('chat_key_set', registration().args).throwOnError();
  }
}

export async function sendSealed(client, channel, options = {}) {
  await enroll(client);
  const roster = await client.rpc('chat_key_roster', { p_channel_id: channel });
  if (roster.error) return roster;
  return client.rpc('send_sealed_message', {
    p_channel_id: channel,
    p_client_id: randomUUID(),
    p_envelope: 'header.' + randomBytes(32).toString('base64url') + '.signature',
    p_roster: roster.data,
    p_deadline: new Date(Date.now() + 60000).toISOString(),
    ...options,
  });
}

export function attachment(channel, sender) {
  const p_client_id = randomUUID();
  const path = channel + '/' + sender + '/' + p_client_id + '/0.bin';
  return {
    path,
    bytes: randomBytes(128),
    args: { p_client_id, p_paths: [path], p_visual: true },
  };
}
