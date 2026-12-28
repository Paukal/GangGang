import { MessageNotShared } from './history.data';
// @vitest-environment node
import { Injector, type DestroyableInjector } from '@angular/core';
import { decodeProtectedHeader } from 'jose';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, beforeEach, vi } from 'vitest';
import { AuthService } from '../../core/auth.service';
import { previewStorage } from '../../core/preview-settings';
import { SUPABASE } from '../../core/supabase';
import { readPreview } from '../notifications/push-preview';
import { ChatData, ChatRetryExpired, type Message } from './chat.data';
import { ChatKeyStore, SealedChatService } from './sealed-chat.service';
import {
  createIdentity,
  fingerprint,
  restoreIdentity,
  type Identity,
  type Roster,
} from './sealed.crypto';
import {
  checkDeliveryKeys,
  makeDeliveryKey,
  openDelivery,
  sealDelivery,
  usesDeliveryKeys,
  type DeliveryPackage,
} from './delivery.crypto';
import { currentDevice, deliveryVault, pruneDeliveries, saveDeliveryKeys } from './delivery-vault';
import { DeliveryService } from './delivery.service';

const user = 'alice',
  peer = 'bob',
  room = 'room';
const binding = { channel_id: room, sender_id: user, client_id: 'first', reply_to: null };
const content = { text: 'local example only', files: [], size: null };
const injectors: DestroyableInjector[] = [];
beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('IDBKeyRange', IDBKeyRange);
  vi.stubGlobal('document', new EventTarget());
  vi.stubGlobal('localStorage', { length: 0 });
  vi.stubGlobal('BroadcastChannel', undefined);
});
afterEach(() => {
  injectors.splice(0).forEach((i) => i.destroy());
  vi.unstubAllGlobals();
});

async function install(id: string, own: Identity, count = 1) {
  const store = new ChatKeyStore();
  const print = await fingerprint(id, own.keys);
  const device = crypto.randomUUID();
  await store.remember(['identity', id], own, print, 0);
  const batch = await Promise.all(
    Array.from({ length: count }, () => makeDeliveryKey(id, device, print, own)),
  );
  await saveDeliveryKeys(
    id,
    print,
    1,
    device,
    batch.map((p) => p.local),
  );
  const signed = batch.map((p) => ({ user: id, device, ...p.published }));
  return { print, device, signed, store, batch };
}

async function pair() {
  const { identity: a } = await createIdentity(user);
  const b = await createIdentity(peer);
  const alice = await install(user, a),
    bob = await install(peer, b.identity);
  const roster = { [user]: a.keys, [peer]: b.identity.keys };
  const claims = [...alice.signed, ...bob.signed];
  const recipients = await checkDeliveryKeys(claims, roster);
  const envelope = await sealDelivery(a, recipients, binding, content);
  const open = (token = envelope) =>
    openDelivery(b.identity, peer, a.keys, binding, token, deliveryVault);
  return { a, b, alice, bob, roster, claims, recipients, envelope, open };
}

it('opens concurrently, consumes only this browser’s private key and restores its wrapped history locally', async () => {
  const { a, b, bob, open, envelope } = await pair();
  const id = bob.signed[0].id;
  expect(bob.batch[0].local.key.extractable).toBe(false);
  expect(usesDeliveryKeys(envelope)).toBe(true);
  await expect(Promise.all([open(), open()])).resolves.toEqual([content, content]);
  expect(await bob.store.get(['delivery', peer, 'private', id])).toBeUndefined();
  const restored = await restoreIdentity(peer, b.identity.keys, b.backup, b.code);
  await bob.store.forgetIdentity(peer);
  expect(await currentDevice(peer)).toBeUndefined();
  expect(await currentDevice(user)).toBeDefined();
  await bob.store.remember(['identity', peer], restored, bob.print, 2);
  await expect(
    openDelivery(restored, peer, a.keys, binding, envelope, deliveryVault),
  ).resolves.toEqual(content);
  const values = await previewStorage('readonly', (store) => {
    const r = store.getAll();
    return () => r.result;
  });
  expect(JSON.stringify(values)).not.toContain(content.text);
  // A new browser restores only its identity, never delivery keys or local history.
  vi.stubGlobal('indexedDB', new IDBFactory());
  await new ChatKeyStore().remember(['identity', peer], restored, bob.print, 0);
  await expect(
    openDelivery(restored, peer, a.keys, binding, envelope, deliveryVault),
  ).rejects.toThrow('unavailable');
});

it('preserves local delivery keys for the correct row and does not accept a second message on a consumed package', async () => {
  const { a, b, bob, recipients, envelope, open } = await pair();
  await expect(
    openDelivery(
      b.identity,
      peer,
      a.keys,
      { ...binding, client_id: 'other' },
      envelope,
      deliveryVault,
    ),
  ).rejects.toThrow();
  expect(await bob.store.get(['delivery', peer, 'private', bob.signed[0].id])).toBeDefined();
  expect(await open()).toEqual(content);
  const other = await sealDelivery(a, recipients, binding, { ...content, text: 'another' });
  await expect(open(other)).rejects.toThrow('unavailable');
});

it('authenticates packages against their pinned account, browser and ID and requires a complete audience', async () => {
  const { claims, roster, b } = await pair();
  const [first, second] = claims;
  for (const rows of [
    [first],
    [first, second, second],
    [first, { ...second, id: 'wrong' }],
    [first, { ...second, device: 'other' }],
  ]) {
    await expect(checkDeliveryKeys(rows, roster)).rejects.toThrow();
  }
  await expect(checkDeliveryKeys(claims, { ...roster, alice: b.identity.keys })).rejects.toThrow();
});

it('only consumes the device used to read a multi-device message and rejects stale enrollment after sign-out', async () => {
  const { a, b, bob, claims, roster } = await pair();
  const other = crypto.randomUUID();
  const extra = await makeDeliveryKey(peer, other, bob.print, b.identity);
  const recipients = await checkDeliveryKeys(
    [...claims, { user: peer, device: other, ...extra.published }],
    roster,
  );
  const envelope = await sealDelivery(a, recipients, binding, content);
  expect(await openDelivery(b.identity, peer, a.keys, binding, envelope, deliveryVault)).toEqual(
    content,
  );
  await bob.store.forgetIdentity(peer);
  await expect(saveDeliveryKeys(peer, bob.print, 1, other, [extra.local])).rejects.toBeDefined();
  vi.stubGlobal('indexedDB', new IDBFactory());
  const store = new ChatKeyStore();
  await store.remember(['identity', peer], b.identity, bob.print, 0);
  await saveDeliveryKeys(peer, bob.print, 1, other, [extra.local]);
  expect(await openDelivery(b.identity, peer, a.keys, binding, envelope, deliveryVault)).toEqual(
    content,
  );
});

it('a notification and the chat share the authenticated local history', async () => {
  const { a, b, envelope, open } = await pair();
  const state = {
    session: { user: peer, expires: Date.now() + 60000 },
    enabled: true,
    generation: 1,
    own: { print: 'bob', value: b.identity },
    peer: { print: 'alice', value: a.keys },
  };
  const request = { user: peer, message: 'row', token: 'test' };
  const get = async () => ({ ...binding, id: 'row', sealed: envelope, version: 0 });
  expect(await readPreview(request, async () => state, get)).toBe(content.text);
  expect(await open()).toEqual(content);
});

it('clears expired local history and never returns timed content after the deadline', async () => {
  const { a, b, envelope, open } = await pair();
  await openDelivery(
    b.identity,
    peer,
    a.keys,
    binding,
    envelope,
    deliveryVault,
    Date.now() + 10000,
  );
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 20000);
  try {
    await expect(open()).rejects.toThrow('Expired');
    await pruneDeliveries(peer);
    await expect(open()).rejects.toThrow('unavailable');
  } finally {
    clock.mockRestore();
  }
});

async function integration() {
  const { identity: a, code, backup } = await createIdentity(user);
  let generation = 1;
  let saved: Record<string, unknown> | null = null;
  const { identity: b } = await createIdentity(peer);
  const directory: Roster = { [user]: a.keys, [peer]: b.keys };
  const packages: DeliveryPackage[] = [];
  let loseNextResponse = false;
  const claims = new Map<unknown, DeliveryPackage[]>();
  let offline = false,
    exhausted = false;
  const wire: string[] = [];
  const request = vi.fn((op: string, args: Record<string, unknown>) => {
    const success = (data: unknown) => ({ data, error: null });
    if (op === 'chat_key_roster') return success(directory);
    if (op === 'chat_key_backup') return success({ keys: a.keys, backup });
    if (op === 'chat_history_enable') {
      if (saved || args['p_rotation_secret'] !== a.rotationSecret)
        throw new Error('Already enabled');
      saved = {
        version: 1,
        credential: args['p_credential'],
        wrapped: args['p_wrapped'],
        recovery: args['p_recovery'],
        consent: args['p_consent'],
      };
      return success(null);
    }
    if (op === 'chat_history_status') return success(saved);
    if (op === 'chat_history_missing') return success([]);
    if (op === 'chat_delivery_status') return success({ [user]: true, [peer]: !exhausted });
    if (op === 'chat_device_keys') {
      packages.push(
        ...(args['p_packages'] as DeliveryPackage[]).map((p) => ({
          ...p,
          user,
          device: args['p_device'] as string,
        })),
      );
      return success({ remaining: packages.filter((p) => p.user === user).length });
    }
    if (op === 'chat_claim_keys') {
      if (offline) return { error: { message: 'Offline' }, status: 0 };
      if (exhausted) return { error: { code: 'P7505' }, status: 400 };
      const key = args['p_request_id'];
      if (claims.has(key)) return success(claims.get(key));
      claims.set(
        key,
        (args['p_users'] as string[]).map(
          (id) =>
            packages.splice(
              packages.findIndex((p) => p.user === id),
              1,
            )[0],
        ),
      );
      if (loseNextResponse) {
        loseNextResponse = false;
        return { error: { message: 'Response lost' }, status: 0 };
      }
      return success(claims.get(key));
    }
    if (op === 'send_sealed_message') {
      wire.push(String(args['p_envelope']));
      return success({ id: 'sent' });
    }
    if (op === 'chat_remove_device')
      return offline ? { error: { message: 'Offline' }, status: 0 } : success(true);
    throw new Error('Unknown RPC ' + op);
  });
  const db = {
    rpc(op: string, args: Record<string, unknown>) {
      return {
        abortSignal() {
          return this;
        },
        setHeader: async () => request(op, args),
      };
    },
  };
  const injector = Injector.create({
    providers: [
      SealedChatService,
      ChatKeyStore,
      DeliveryService,
      { provide: ChatData, useValue: { senderAuthorization: async () => 'session' } },
      { provide: SUPABASE, useValue: db },
      {
        provide: AuthService,
        useValue: {
          user: () => ({ id: user }),
          generation: () => generation,
          chatSessionId: async () => 'sid',
        },
      },
    ],
  });
  injectors.push(injector);
  const service = injector.get(SealedChatService);
  const store = injector.get(ChatKeyStore);
  await store.remember(['identity', user], a, await fingerprint(user, a.keys), 0);
  packages.push(...(await install(peer, b, 4)).signed);
  const status = await service.inspect(user, room);
  const send = () =>
    service.encrypt(binding, content.text, [], null, null, status, { queueOffline: true });
  return {
    a,
    b,
    service,
    code,
    changeSession: () => generation++,
    delivery: injector.get(DeliveryService),
    store,
    send,
    request,
    wire,
    loseResponse: () => (loseNextResponse = true),
    setOffline: (value: boolean) => (offline = value),
    exhaust: () => (exhausted = true),
  };
}

it('uses real enrollment and device delivery through the composer, and clears only this account on sign-out', async () => {
  const { service, store, a, b, send, request } = await integration();
  const payload = await send();
  const row = { ...binding, kind: 'user', payload } as unknown as Message;
  await expect(service.open(user, row)).resolves.toMatchObject(content);
  await expect(
    openDelivery(b, peer, a.keys, binding, payload.sealed, deliveryVault),
  ).resolves.toMatchObject(content);
  expect(JSON.stringify(request.mock.calls)).not.toContain(content.text);
  expect(JSON.stringify(request.mock.calls)).not.toContain(a.rotationSecret);
  const state = await service.localKeyState(user);
  expect(await service.forget(user, state)).toBe(true);
  expect(await currentDevice(user)).toBeUndefined();
  expect(await store.get(['identity', user])).toBeUndefined();
  expect(await currentDevice(peer)).toBeDefined();
  await expect(service.open(user, row)).rejects.toThrow('Restore');
});

it('finishes key cleanup but reports a local draft erasure failure', async () => {
  const { service, store } = await integration();
  vi.stubGlobal('localStorage', {
    length: 1,
    key: () => 'gg-draft:alice:room',
    removeItem: () => {
      throw new Error('disabled');
    },
  });
  await expect(service.forget(user, await service.localKeyState(user))).rejects.toThrow('drafts');
  expect(await currentDevice(user)).toBeUndefined();
  expect(await store.get(['identity', user])).toBeUndefined();
});

it('protects offline drafts locally and retries the same forward-secret ciphertext', async () => {
  const { service, a, b, send, wire, setOffline } = await integration();
  setOffline(true);
  const payload = await send();
  expect(payload.sealed).toMatch(/^local:/);
  const row = { ...binding, kind: 'user', payload } as unknown as Message;
  await expect(service.open(user, row)).resolves.toMatchObject(content);
  setOffline(false);
  await service.deliver(row);
  await service.deliver(row);
  expect(wire).toHaveLength(2);
  expect(wire[0]).toBe(wire[1]);
  expect(usesDeliveryKeys(wire[0])).toBe(true);
  expect(await openDelivery(b, peer, a.keys, binding, wire[0], deliveryVault)).toMatchObject(
    content,
  );
});

it.each([true, false])('allocates only once across two tabs with Web Locks = %s', async (locks) => {
  const { service, request, send, wire, setOffline } = await integration();
  setOffline(true);
  const payload = await send();
  const row = { ...binding, kind: 'user', payload } as unknown as Message;
  setOffline(false);
  let tail = Promise.resolve<unknown>(undefined);
  vi.stubGlobal('navigator', {
    onLine: true,
    locks: locks
      ? { request: (_key: string, run: () => Promise<unknown>) => (tail = tail.then(run)) }
      : undefined,
  });
  // Two independent injectors share only the database and mocked server.
  const second = Injector.create({
    providers: [SealedChatService, ChatKeyStore],
    parent: injectors[0],
  });
  injectors.push(second);
  request.mockClear();
  await Promise.all([service.deliver(row), second.get(SealedChatService).deliver(row)]);
  expect(request.mock.calls.filter(([op]) => op === 'chat_claim_keys')).toHaveLength(1);
  expect(wire).toHaveLength(2);
  expect(wire[0]).toBe(wire[1]);
});

it('does not spend a package after the queued message expires waiting for a lock', async () => {
  const { service, send, setOffline, request } = await integration();
  setOffline(true);
  const payload = await send();
  const row = { ...binding, kind: 'user', payload } as unknown as Message;
  setOffline(false);
  vi.stubGlobal('navigator', {
    onLine: true,
    locks: {
      request: (_key: string, run: () => Promise<unknown>) => {
        payload.deadline = 1;
        return run();
      },
    },
  });
  request.mockClear();
  await expect(service.deliver(row)).rejects.toBeInstanceOf(ChatRetryExpired);
  expect(request.mock.calls.filter(([op]) => op === 'chat_claim_keys')).toHaveLength(0);
});

it('takes over an abandoned queue lease and fences its old owner', async () => {
  const first = new ChatKeyStore(),
    next = new ChatKeyStore();
  expect(await first.preparationLease(user, 'client', 'first', 'acquire')).toBe(true);
  expect(await next.preparationLease(user, 'client', 'next', 'acquire')).toBe(false);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61000);
  try {
    expect(await next.preparationLease(user, 'client', 'next', 'acquire')).toBe(true);
    await expect(first.publishQueued(user, 'client', 0, 'stale', 'first')).rejects.toThrow();
    expect(await next.publishQueued(user, 'client', 0, 'current', 'next')).toBe('current');
    expect(await first.preparationLease(user, 'client', 'first', 'release')).toBe(false);
    expect(await first.preparationLease(user, 'client', 'first', 'renew')).toBe(false);
    expect(await next.preparationLease(user, 'client', 'next', 'release')).toBe(true);
  } finally {
    clock.mockRestore();
  }
});

it('never silently downgrades on exhaustion and flags a member without a ready device', async () => {
  const { service, send, exhaust, wire } = await integration();
  exhaust();
  await expect(send()).rejects.toMatchObject({ code: 'P7505' });
  expect(wire).toEqual([]);
  expect((await service.inspect(user, room)).peers[0]).toMatchObject({
    user: peer,
    needsDevice: true,
    fingerprint: expect.any(String),
  });
});

it('retries removal with only a public browser ID after signing out offline', async () => {
  const { service, delivery, store, send, setOffline } = await integration();
  await send();
  const device = (await currentDevice(user))!;
  setOffline(true);
  await service.forget(user, await service.localKeyState(user));
  expect(await currentDevice(user)).toBeUndefined();
  expect(await store.get(['identity', user])).toBeUndefined();
  expect(await store.get(['unregister', user, device.id])).toBe(true);
  setOffline(false);
  await delivery.maintain(user);
  expect(await store.get(['unregister', user, device.id])).toBeUndefined();
});

it('checks timed rows on their first open and shortens the sender’s provisional deadline on delivery', async () => {
  const { a, b, bob, envelope, open } = await pair();
  const read = (expires: number) =>
    openDelivery(b.identity, peer, a.keys, binding, envelope, deliveryVault, expires);
  const now = Date.now();
  await expect(read(now - 1)).rejects.toThrow('Expired');
  expect(await bob.store.get(['delivery', peer, 'private', bob.signed[0].id])).toBeDefined();
  await read(now + 120000);
  await read(now + 90000);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 75000);
  try {
    await expect(open()).resolves.toEqual(content);
    clock.mockReturnValue(now + 91000);
    await expect(open()).rejects.toThrow('Expired');
  } finally {
    clock.mockRestore();
  }
});

it('retries a lost claim response with one ID and signs it into this envelope only', async () => {
  const { send, request, loseResponse } = await integration();
  loseResponse();
  const first = await send();
  const second = await send();
  const claims = request.mock.calls
    .filter(([op]) => op === 'chat_claim_keys')
    .map(([, args]) => args);
  expect(claims).toHaveLength(3);
  expect(claims[0]).toEqual(claims[1]);
  expect(claims[0]['p_client_id']).toBe(binding.client_id);
  expect(claims[0]['p_request_id']).toEqual(expect.any(String));
  expect(decodeProtectedHeader(first.sealed)['request_id']).toBe(claims[0]['p_request_id']);
  expect(claims[2]['p_request_id']).not.toBe(claims[0]['p_request_id']);
  expect(decodeProtectedHeader(second.sealed)['request_id']).toBe(claims[2]['p_request_id']);
});

it('includes an offline recipient archive only after a valid signed opt-in and excludes temporary content', async () => {
  const { archivePrivate, createHistoryBackup } = await import('./history.crypto');
  const { a, b, claims, roster } = await pair();
  const record = await createHistoryBackup(peer, b.identity, b.code, {
    credential: 'a',
    key: new Uint8Array(32),
  });
  const recipients = await checkDeliveryKeys(
    claims.map((p) => ({ ...p, consent: record.consent })),
    roster,
  );
  expect(recipients[0].archive).toBeUndefined();
  expect(recipients[1].archive).toBeDefined();
  const envelope = await sealDelivery(a, recipients, binding, content);
  const excluded = await Promise.all([
    sealDelivery(a, recipients, binding, { ...content, viewOnce: true }),
    sealDelivery(a, recipients, binding, { ...content, location: { lat: 1 } }),
    sealDelivery(a, recipients, binding, content, crypto.randomUUID(), true),
  ]);
  vi.stubGlobal('indexedDB', new IDBFactory());
  const identity = await restoreIdentity(peer, b.identity.keys, b.backup, b.code);
  const fetch = vi.fn().mockResolvedValue(null);
  const open = (token: string) =>
    openDelivery(identity, peer, a.keys, binding, token, deliveryVault, undefined, { fetch });
  await expect(open(envelope)).rejects.toThrow('unavailable');
  identity.archivePrivate = await archivePrivate(peer, identity.keys, record, b.code);
  await expect(open(envelope)).resolves.toEqual(content);
  expect(fetch).not.toHaveBeenCalled();
  for (const token of excluded) await expect(open(token)).rejects.toThrow('unavailable');
  await expect(
    openDelivery(
      identity,
      peer,
      a.keys,
      { ...binding, client_id: 'different' },
      envelope,
      deliveryVault,
      undefined,
      { fetch },
    ),
  ).rejects.toThrow();
});

it('rewraps a previously received message for a different browser and rejects replay to another message', async () => {
  const { archivePrivate, archiveConsent, createHistoryBackup } = await import('./history.crypto');
  const { a, b, open, envelope, recipients } = await pair();
  await open();
  const record = await createHistoryBackup(peer, b.identity, b.code, {
    credential: 'a',
    key: new Uint8Array(32),
  });
  const key = await archiveConsent(peer, b.identity.keys, record.consent);
  const save = vi.fn();
  await openDelivery(b.identity, peer, a.keys, binding, envelope, deliveryVault, undefined, {
    archive: { key, save },
  });
  const [digest, wrapped] = save.mock.calls[0];
  expect(JSON.stringify(wrapped)).not.toContain(content.text);
  const another = await sealDelivery(a, recipients, binding, { ...content, text: 'different' });
  vi.stubGlobal('indexedDB', new IDBFactory());
  const identity = await restoreIdentity(peer, b.identity.keys, b.backup, b.code);
  identity.archivePrivate = await archivePrivate(peer, identity.keys, record, b.code);
  const fetch = vi.fn().mockResolvedValue(wrapped);
  await expect(
    openDelivery(identity, peer, a.keys, binding, envelope, deliveryVault, undefined, { fetch }),
  ).resolves.toEqual(content);
  expect(fetch).toHaveBeenCalledWith(digest);
  await expect(
    openDelivery(identity, peer, a.keys, binding, another, deliveryVault, undefined, { fetch }),
  ).rejects.toThrow();
  await expect(
    openDelivery(identity, peer, a.keys, binding, envelope, deliveryVault, Date.now() - 1, {
      fetch,
    }),
  ).rejects.toThrow('Expired');
});

it('links an existing nonexportable identity using a saved code, then restores it after Forget by passkey or fallback', async () => {
  const { service, code, a, request, store } = await integration();
  const print = await fingerprint(user, a.keys);
  const key = crypto.getRandomValues(new Uint8Array(32));
  const credential = vi.fn(async () => ({ credential: 'Y3JlZA', key: key.slice() }));
  const active = () => true;
  const link = async (value: string) =>
    service.enableHistory(
      user,
      print,
      await service.validateHistoryCode(user, print, value),
      credential,
      active,
    );
  await expect(link('wrong')).rejects.toThrow();
  expect(credential).not.toHaveBeenCalled();
  expect(await service.history.status(user)).toBeNull();
  await link(code);
  const record = (await service.history.status(user))!;
  expect(JSON.stringify(request.mock.calls)).not.toContain(code);
  expect((await service.localKeyState(user)).backedUp).toBe(true);
  expect((await service.inspectRecovery(user)).archiveUnlocked).toBe(true);
  await service.forget(user);
  await service.restorePasskey(user, print, record, credential, active);
  expect((await store.current<Identity>(['identity', user]))?.archivePrivate?.extractable).toBe(
    false,
  );
  await service.forget(user);
  await service.restore(user, code, record);
  expect((await service.inspectRecovery(user)).archiveUnlocked).toBe(true);
});

it.each(['account', 'forget', 'dialog'])(
  'does not enroll a late credential after a change to the %s',
  async (change) => {
    const { service, code, a, changeSession } = await integration();
    const print = await fingerprint(user, a.keys);
    let active = true;
    await expect(
      service.enableHistory(
        user,
        print,
        await service.validateHistoryCode(user, print, code),
        async () => {
          if (change === 'account') changeSession();
          else if (change === 'forget') await service.forget(user);
          else active = false;
          return { credential: 'Y3JlZA', key: new Uint8Array(32) };
        },
        () => active,
      ),
    ).rejects.toThrow();
    expect(await service.history.status(user)).toBeNull();
    expect((await service.inspectRecovery(user)).archiveUnlocked).toBe(false);
  },
);

it('recognizes an omitted recipient only after validating the sender signature', async () => {
  const { a, b, recipients, open } = await pair();
  const omitted = await sealDelivery(
    a,
    recipients.filter((r) => r.user === user),
    binding,
    content,
  );
  await expect(open(omitted)).rejects.toBeInstanceOf(MessageNotShared);
  await expect(
    openDelivery(b.identity, peer, b.identity.keys, binding, omitted, deliveryVault),
  ).rejects.not.toBeInstanceOf(MessageNotShared);
});
