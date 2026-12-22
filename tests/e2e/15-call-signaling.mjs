// Confirm a normal call admission and server-authored signal through the
// disposable local Supabase Auth, PostgREST and Realtime services.
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';

const url = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321';
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname));
const key =
  process.env.SUPABASE_PUBLISHABLE_KEY ?? 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH';
const club = '11111111-1111-4111-8111-111111111111';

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

const caller = await login('aiste');
const receiver = await login('tomas');
const { data: dm } = await caller.client
  .rpc('open_direct_chat', { p_club_id: club, p_user_id: receiver.id })
  .throwOnError();
const { data: call } = await caller.client
  .rpc('start_call', { p_channel_id: dm.id })
  .throwOnError();
const signal = { type: 'media', mic: true, cam: false };
const send = () => caller.client.rpc('send_call_signal', { p_call_id: call.id, p_signal: signal });
await receiver.client.rpc('join_call', { p_call_id: call.id }).throwOnError();

const channel = receiver.client.channel(`call-signal:${call.id}:${receiver.id}`, {
  config: { private: true },
});
let receive;
const received = new Promise((resolve) => (receive = resolve));
try {
  await new Promise((resolve, reject) => {
    channel.on('broadcast', { event: 'signal' }, ({ payload }) => receive(payload)).subscribe(
      (status, error) => {
        if (status === 'SUBSCRIBED') resolve();
        else reject(error ?? new Error('Call signal subscription ' + status));
      },
      12000,
    );
  });
  let message;
  // A local stack may need a moment for the database broadcast replication.
  for (let attempt = 0; attempt < 5 && !message; attempt++) {
    await send().throwOnError();
    message = await Promise.race([
      received,
      new Promise((resolve) => setTimeout(resolve, 2000)),
    ]);
  }
  assert.ok(message, 'the admitted receiver gets the signal');
  assert.equal(message.from, caller.id);
  assert.equal(message.type, signal.type);
  assert.equal(message.mic, signal.mic);
  assert.equal(message.cam, signal.cam);
  console.log('ok   Admitted recipient receives an authenticated call signal from the database');
} finally {
  await receiver.client.removeChannel(channel);
  await caller.client.rpc('leave_call', { p_call_id: call.id });
  await Promise.all([
    caller.client.auth.signOut({ scope: 'local' }),
    receiver.client.auth.signOut({ scope: 'local' }),
  ]);
}
