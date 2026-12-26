// Exercise the real Auth, Data API, Storage and dispatch worker on the local stack.
import assert from 'node:assert/strict';
import { createECDH, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { createClient } from '@supabase/supabase-js';

const url = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321';
const connectionString =
  process.env.SUPABASE_DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
for (const endpoint of [url, connectionString]) {
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(new URL(endpoint).hostname));
}
const key =
  process.env.SUPABASE_PUBLISHABLE_KEY ?? 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH';
const club = randomUUID();
const requestId = randomUUID();
const bucket = 'fund-receipts';
const receipt = `${club}/${randomUUID()}.png`;
const orphan = `${club}/${randomUUID()}.png`;
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==',
  'base64',
);
const firstDevice = `https://127.0.0.1:9/browser-one/${randomUUID()}`;
const secondDevice = `https://127.0.0.1:9/browser-two/${randomUUID()}`;
const clients = [];

async function login(account) {
  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await client.auth.signInWithPassword({
    email: `${account}@ganggang.local`,
    password: 'password123',
  });
  assert.ifError(error);
  clients.push(client);
  return { client, id: data.user.id };
}

async function verifyFund(admin, member) {
  const uploader = admin.storage.from(bucket);
  const reader = member.storage.from(bucket);
  assert.ifError((await uploader.upload(receipt, png, { contentType: 'image/png' })).error);
  assert.ok((await reader.download(receipt)).error, 'an unattached receipt is private');

  const request = {
    p_club_id: club,
    p_kind: 'expense',
    p_user_id: null,
    p_amount_cents: 1250,
    p_period: null,
    p_note: 'Synthetic API fixture',
    p_receipt_path: receipt,
    p_request_id: requestId,
  };
  const { data: entry } = await admin.rpc('add_fund_entry', request).throwOnError();
  assert.match(entry, /^[0-9a-f-]{36}$/);
  const replay = await admin.rpc('add_fund_entry', request).throwOnError();
  assert.equal(replay.data, entry);
  const conflict = await admin.rpc('add_fund_entry', { ...request, p_amount_cents: 1400 });
  assert.equal(conflict.error?.code, 'P0001');
  const { data: snapshot } = await member.rpc('fund_snapshot', {
    p_club_id: club,
    p_period: new Date().toISOString().slice(0, 10),
  }).throwOnError();
  assert.equal(snapshot.spent_cents, 1250);

  const downloaded = await reader.download(receipt);
  assert.ifError(downloaded.error);
  assert.deepEqual(Buffer.from(await downloaded.data.arrayBuffer()), png);
  await admin.rpc('delete_fund_entry', { p_entry_id: entry }).throwOnError();
  assert.ok((await reader.download(receipt)).error, 'deletion revokes new receipt reads');
  const afterDelete = await admin.rpc('add_fund_entry', request).throwOnError();
  assert.equal(afterDelete.data, entry);
  const ledger = await member.from('fund_entries').select('id').eq('id', entry).throwOnError();
  assert.deepEqual(ledger.data, []);
  console.log('ok   Receipt access follows ledger references and a deleted expense stays deleted on replay');
}

async function saveDevice(client, address) {
  const keyPair = createECDH('prime256v1');
  keyPair.generateKeys();
  await client.rpc('save_push_subscription', {
    p_endpoint: address,
    p_p256dh: keyPair.getPublicKey().toString('base64url'),
    p_auth: randomBytes(16).toString('base64url'),
  }).throwOnError();
}

async function deviceStatus(client, address) {
  const { data } = await client.rpc('push_delay_status', { p_endpoint: address }).throwOnError();
  return data.test;
}

async function verifyDevices(admin, member) {
  await saveDevice(admin, firstDevice);
  await saveDevice(admin, secondDevice);
  const denied = await member.rpc('send_lock_test', { p_endpoint: firstDevice });
  assert.equal(denied.error?.code, 'P0001');
  const { data: started } = await admin.rpc('send_lock_test', { p_endpoint: firstDevice }).throwOnError();
  assert.match(started, /^[0-9a-f-]{36}$/);
  assert.equal((await deviceStatus(admin, firstDevice)).id, started);
  assert.equal(await deviceStatus(admin, secondDevice), null);
  assert.equal(await deviceStatus(member, firstDevice), null);
  await saveDevice(member, firstDevice);
  assert.equal(await deviceStatus(admin, firstDevice), null);
  assert.equal(await deviceStatus(member, firstDevice), null);
  console.log('ok   A second browser and a replacement account cannot inherit lock-screen test results');
}

async function verifyCleanup(db, admin) {
  const storage = admin.storage.from(bucket);
  assert.ifError((await storage.upload(orphan, png, { contentType: 'image/png' })).error);
  await db.query('begin');
  try {
    const aged = await db.query(`update storage.objects set created_at = now() - interval '2 days'
      where bucket_id = $1 and name = $2`, [bucket, orphan]);
    assert.equal(aged.rowCount, 1);
    await db.query(`insert into public.storage_cleanup (bucket,name,attempts,last_error,updated_at)
      values ($1,$2,10,'synthetic transient failure',now()-interval '2 days')`, [bucket, orphan]);
    await db.query('select public.run_cleanup()');
    const rearmed = await db.query(`select attempts from public.storage_cleanup
      where bucket = $1 and name = $2`, [bucket, orphan]);
    assert.equal(rearmed.rowCount, 1);
    assert.ok(rearmed.rows[0].attempts < 10, 'the sweep rearms an exhausted cleanup');
    await db.query('commit');
  } catch (error) {
    await db.query('rollback');
    throw error;
  }

  const deadline = Date.now() + 40_000;
  do {
    const { rows: [{ remaining }] } = await db.query(`select
      exists (select 1 from public.storage_cleanup where bucket = $1 and name = $2)
      or exists (select 1 from storage.objects where bucket_id = $1 and name = $2) as remaining`,
      [bucket, orphan]);
    if (!remaining) {
      assert.ok((await storage.upload(orphan, png, { contentType: 'image/png' })).error,
        'cleanup keeps the removed path retired');
      console.log('ok   The rearmed dispatch job removes the orphan and retires its path');
      return;
    }
    await delay(500);
  } while (Date.now() < deadline);
  assert.fail('the rearmed dispatch job did not remove the object and acknowledge the queue item');
}

const db = new pg.Client({ connectionString, connectionTimeoutMillis: 10_000, statement_timeout: 5000 });
await db.connect();
try {
  const { client: admin, id: adminId } = await login('admin');
  const { client: member, id: memberId } = await login('aiste');
  await db.query("insert into public.clubs (id,name) values ($1,'Fund and device API fixtures')", [club]);
  await db.query('insert into public.club_settings (club_id) values ($1)', [club]);
  await db.query(`insert into public.club_members (club_id,user_id,role,status) values
    ($1,$2,'admin','active'), ($1,$3,'member','active')`, [club, adminId, memberId]);
  await verifyFund(admin, member);
  await verifyDevices(admin, member);
  await verifyCleanup(db, admin);
} finally {
  try {
    const endpoints = [firstDevice, secondDevice];
    await db.query(`delete from public.notification_deliveries where id in (
      select t.delivery_id from chat_private.lock_tests t
      join public.push_subscriptions s on s.id = t.subscription_id where s.endpoint = any($1))`,
      [endpoints]);
    await db.query('delete from public.push_subscriptions where endpoint = any($1)', [endpoints]);
    await db.query('delete from fund_private.requests where request_id = $1', [requestId]);
    await db.query('delete from public.clubs where id = $1', [club]);
    // Let Storage remove any uploaded bytes left by a failed assertion.
    const queued = await db.query(`insert into public.storage_cleanup (bucket,name)
      select bucket_id,name from storage.objects where bucket_id = $1 and name = any($2)
      on conflict do nothing`, [bucket, [receipt, orphan]]);
    if (queued.rowCount) await db.query('select public.kick_push_dispatch()');
  } finally {
    await Promise.allSettled(clients.map((client) => client.auth.signOut({ scope: 'local' })));
    await db.end();
  }
}
