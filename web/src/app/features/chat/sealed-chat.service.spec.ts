// @vitest-environment node
import { DeliveryService } from './delivery.service';
import { TestBed } from '@angular/core/testing';
import { afterAll, vi } from 'vitest';
import { AuthService } from '../../core/auth.service';
import { SUPABASE } from '../../core/supabase';
import { ChatData, type Message } from './chat.data';
import { readDraft as readLegacyDraft, writeDraft as writeLegacyDraft } from './chat-storage';
import { ChatKeyStore, SealedChatService, type SealedPayload } from './sealed-chat.service';
import {
  createIdentity,
  fingerprint,
  sealMessage,
  openMessage,
  type PublicKeys,
} from './sealed.crypto';

const room = 'room',
  alice = 'alice',
  bob = 'bob';
const binding = { sender_id: alice, channel_id: room, client_id: 'client', reply_to: null };

afterAll(() => vi.unstubAllGlobals());

function sentRow(payload: SealedPayload, sealedLiveUntil: string | null = null): Message {
  return {
    ...binding,
    id: 'sent-message',
    kind: 'user',
    created_at: new Date().toISOString(),
    sealed_live_until: sealedLiveUntil,
    payload,
  } as unknown as Message;
}

async function setup() {
  vi.stubGlobal('document', new EventTarget());
  const legacy = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    get length() {
      return legacy.size;
    },
    key: (index: number) => [...legacy.keys()][index] ?? null,
    getItem: (key: string) => legacy.get(key) ?? null,
    setItem: (key: string, value: string) => legacy.set(key, value),
    removeItem: (key: string) => legacy.delete(key),
  });
  const local = new Map<string, unknown>();
  const store = {
    async get(k: string[]) {
      return local.get(k.join('/'));
    },
    async put(k: string[], v: unknown) {
      local.set(k.join('/'), v);
    },
    async delete(k: string[]) {
      local.delete(k.join('/'));
    },
    async forgetIdentity(user: string) {
      await this.delete(['identity', user]);
    },
    async deleteMatching(k: string[], v: string) {
      if ((await this.get(k)) === v) await this.delete(k);
    },
    async putIfMissing(k: string[], v: unknown, canInsert?: () => boolean) {
      const key = k.join('/');
      if (!local.has(key) && (canInsert?.() ?? true)) local.set(key, v);
    },
    async current(k: string[]) {
      return ((await this.get(k)) as { value: unknown }[] | undefined)?.[0]?.value;
    },
    async remember(k: string[], value: unknown, print: string) {
      const old = (await this.get(k)) as { retired?: number }[] | undefined;
      if (old) old[0].retired = Date.now();
      await this.put(k, [{ value, print }, ...(old ?? [])]);
    },
  };
  const directory: Record<string, PublicKeys | null> = { alice: null, bob: null };
  const uploaded = new Map<string, Blob>();
  const upload = vi.fn(async (path: string, blob: Blob) => {
    uploaded.set(path, blob);
    return { error: null };
  });
  const download = vi.fn(async (path: string) => ({ data: uploaded.get(path), error: null }));
  const write = vi.fn();
  const db = {
    rpc: (op: string, args?: unknown) => {
      const request = {
        abortSignal: () => request,
        setHeader: async () =>
          op === 'chat_key_roster'
            ? { data: { ...directory }, error: null }
            : { data: op === 'chat_key_backup' ? null : write(op, args), error: null },
      };
      return request;
    },
    storage: { from: () => ({ upload, download }) },
  };
  TestBed.configureTestingModule({
    providers: [
      // Audience and media fixtures use the historical wire codec. The real
      // delivery service and IDB lifecycle are exercised in delivery.spec.ts.
      {
        provide: DeliveryService,
        useValue: {
          availability: async () => ({}),
          seal: (
            identity: Parameters<typeof sealMessage>[0],
            roster: Parameters<typeof sealMessage>[1],
            _directory: unknown,
            context: Parameters<typeof sealMessage>[2],
            content: unknown,
          ) => sealMessage(identity, roster, context, content),
        },
      },
      { provide: ChatKeyStore, useValue: store },
      { provide: AuthService, useValue: { user: () => ({ id: alice }) } },
      { provide: SUPABASE, useValue: db },
      { provide: ChatData, useValue: { senderAuthorization: async () => 'test' } },
    ],
  });
  const service = TestBed.inject(SealedChatService);
  const a = (await createIdentity(alice)).identity;
  await store.remember(['identity', alice], a, await fingerprint(alice, a.keys));
  directory[alice] = a.keys;
  const b = (await createIdentity(bob)).identity;
  const verify = async (keys: PublicKeys) => {
    directory[bob] = keys;
    await service.inspect(alice, room);
    await service.verify(alice, bob, await fingerprint(bob, keys), room);
  };
  return { service, a, b, verify, directory, upload, download, write, local };
}

it('sends to enrolled members and preserves the full roster for the server check', async () => {
  const { service, a, b, directory } = await setup();
  directory[bob] = b.keys;
  directory['paused'] = null;
  const status = await service.inspect(alice, room);
  const { peers } = status;
  expect(peers[0]).toMatchObject({ user: bob, verified: false, changed: false });
  expect(peers[1]).toMatchObject({ user: 'paused', fingerprint: null, changed: false });
  const sent = await service.encrypt(binding, 'private', [], null, 60, status);
  expect(sent.roster).toEqual(directory);
  await expect(openMessage(b, bob, a.keys, binding, sent.sealed)).resolves.toMatchObject({
    text: 'private',
  });
  await expect(openMessage(a, alice, a.keys, binding, sent.sealed)).resolves.toMatchObject({
    text: 'private',
  });
  const later = (await createIdentity('paused')).identity;
  await expect(openMessage(later, 'paused', a.keys, binding, sent.sealed)).rejects.toThrow(
    'recipient',
  );
});

it('revises only for original recipients who are still in the room', async () => {
  const { service, a, b, directory, write } = await setup();
  const departed = (await createIdentity('departed')).identity;
  const newcomer = (await createIdentity('newcomer')).identity;
  directory[bob] = b.keys;
  directory['departed'] = departed.keys;
  const initial = await service.encrypt(
    binding,
    'Before revision',
    [],
    null,
    null,
    await service.inspect(alice, room),
  );
  const row = sentRow(initial);
  delete directory['departed'];
  directory['newcomer'] = newcomer.keys;

  await service.revise(alice, row, 'Private revised words');

  expect(write).toHaveBeenCalledExactlyOnceWith('revise_sealed_message', {
    p_message_id: row.id,
    p_version: 0,
    p_roster: directory,
    p_live: false,
    p_envelope: expect.any(String),
  });
  const request = write.mock.calls[0][1] as { p_envelope: string };
  expect(JSON.stringify(request)).not.toContain('Private revised words');
  await expect(openMessage(b, bob, a.keys, binding, request.p_envelope)).resolves.toMatchObject({
    text: 'Private revised words',
    version: 1,
  });
  await expect(
    openMessage(departed, 'departed', a.keys, binding, initial.sealed),
  ).resolves.toMatchObject({
    text: 'Before revision',
  });
  await expect(
    openMessage(departed, 'departed', a.keys, binding, request.p_envelope),
  ).rejects.toThrow('recipient');
  await expect(
    openMessage(newcomer, 'newcomer', a.keys, binding, request.p_envelope),
  ).rejects.toThrow('recipient');
  await expect(
    service.open(alice, {
      ...row,
      payload: { sealed: request.p_envelope, version: 0 },
    }),
  ).rejects.toThrow('Wrong message version');
});

it('sends a live location update as ciphertext and never passes coordinates to the RPC', async () => {
  const { service, a, b, directory, write } = await setup();
  directory[bob] = b.keys;
  const at = new Date();
  const location = { lat: 54.123456, lng: 25.123456, acc: 4, at: at.toISOString() };
  const payload = await service.encrypt(
    binding,
    '',
    [],
    null,
    null,
    await service.inspect(alice, room),
    { location },
  );
  const row = sentRow(payload, new Date(at.valueOf() + 60_000).toISOString());
  const update = { ...location, lat: 55.987654, lng: 26.987654, acc: 7 };
  await service.revise(alice, row, update);

  expect(write).toHaveBeenCalledExactlyOnceWith('revise_sealed_message', {
    p_message_id: row.id,
    p_version: 0,
    p_roster: directory,
    p_live: true,
    p_envelope: expect.any(String),
  });
  const request = write.mock.calls[0][1] as { p_envelope: string };
  expect(JSON.stringify(request)).not.toContain(String(update.lat));
  expect(JSON.stringify(request)).not.toContain(String(update.lng));
  await expect(openMessage(b, bob, a.keys, binding, request.p_envelope)).resolves.toMatchObject({
    text: '',
    location: update,
    version: 1,
  });
});

it('uploads a fresh encrypted copy of a forwarded photo for the new room only', async () => {
  const { service, a, b, directory, upload, download, local } = await setup();
  const recipient = (await createIdentity('recipient')).identity;
  directory[bob] = b.keys;
  const photoBytes = 'demo photo bytes';
  const original = await service.encrypt(
    binding,
    'Photo caption',
    [
      {
        photo: {
          blob: new Blob([photoBytes], { type: 'image/jpeg' }),
          width: 2,
          height: 2,
          ext: 'jpg',
        },
      },
    ],
    null,
    null,
    await service.inspect(alice, room),
  );
  local.delete('upload/alice/' + original.paths[0]);
  const originalContent = await service.open(alice, sentRow(original));
  const copy = await service.copyMedia(alice, originalContent);
  expect(download).toHaveBeenCalledExactlyOnceWith(original.paths[0]);
  delete directory[bob];
  directory['recipient'] = recipient.keys;
  const target = { ...binding, channel_id: 'other', client_id: 'forward' };
  const forwarded = await service.encrypt(
    target,
    copy.text,
    copy.media,
    null,
    null,
    await service.inspect(alice, target.channel_id),
    { forwarded: true },
  );

  expect(upload).toHaveBeenCalledTimes(2);
  expect(forwarded.paths[0]).not.toBe(original.paths[0]);
  expect(await upload.mock.calls[1][1].text()).not.toContain(photoBytes);
  const forwardedRow = { ...sentRow(forwarded), ...target };
  const forwardedContent = await service.open(alice, forwardedRow);
  expect(forwardedContent.files[0].key).not.toBe(originalContent.files[0].key);
  expect(await (await service.download(alice, forwardedContent.files[0])).text()).toBe(photoBytes);
  await expect(
    openMessage(recipient, 'recipient', a.keys, target, forwarded.sealed),
  ).resolves.toMatchObject({
    text: 'Photo caption',
    forwarded: true,
    files: [{ path: forwarded.paths[0] }],
  });
  await expect(openMessage(b, bob, a.keys, target, forwarded.sealed)).rejects.toThrow('recipient');
});

it('migrates only on request and clears plaintext after persisting ciphertext', async () => {
  const { service, local } = await setup();
  writeLegacyDraft(alice, room, 'draft from the older app');
  expect(await service.readDraft(alice, room)).toBe('');
  expect(readLegacyDraft(alice, room)).toBe('draft from the older app');
  expect(service.hasLegacyDraft(alice, room)).toBe(true);
  expect(await service.restoreLegacyDraft(alice, room)).toBe('draft from the older app');
  expect(readLegacyDraft(alice, room)).toBe('');
  expect(local.get('draft/alice/room')).not.toContain('draft from the older app');
  expect(await service.readDraft(alice, room)).toBe('draft from the older app');
});

it('preserves both drafts and restores the earlier one only on request after Send', async () => {
  const { service } = await setup();
  writeLegacyDraft(alice, room, 'draft written in another tab');
  service.saveDraft(alice, room, 'current encrypted draft');
  const snapshot = await service.submittedDraft(alice, room, 'current encrypted draft');
  expect(await service.restoreLegacyDraft(alice, room)).toBe('');
  expect(await service.readDraft(alice, room)).toBe('current encrypted draft');
  expect(readLegacyDraft(alice, room)).toBe('draft written in another tab');
  expect(snapshot).toBeDefined();
  await service.clearSubmittedDraft(alice, room, snapshot!);
  expect(await service.readDraft(alice, room)).toBe('');
  expect(await service.restoreLegacyDraft(alice, room)).toBe('draft written in another tab');
  expect(readLegacyDraft(alice, room)).toBe('');
});

it('skips old recovery codes and removes the account’s legacy drafts on Forget', async () => {
  const { service, local } = await setup();
  writeLegacyDraft(alice, room, 'ggrestore1.example');
  writeLegacyDraft(alice, 'other', 'old private draft');
  writeLegacyDraft(bob, room, 'another account draft');
  expect(service.hasLegacyDraft(alice, room)).toBe(false);
  expect(await service.restoreLegacyDraft(alice, room)).toBe('');
  expect(local.has('draft/alice/room')).toBe(false);
  await expect(service.restoreLegacyDraft(bob, room)).rejects.toThrow();
  await service.forget(alice);
  expect(readLegacyDraft(alice, room)).toBe('');
  expect(readLegacyDraft(alice, 'other')).toBe('');
  expect(readLegacyDraft(bob, room)).toBe('another account draft');
});

it('records first use separately from an explicit fingerprint comparison across chats', async () => {
  const { service, a, b, directory } = await setup();
  directory[bob] = b.keys;
  const status = await service.inspect(alice, room);
  const context = { ...binding, sender_id: bob };
  const row = {
    ...context,
    kind: 'user',
    created_at: new Date().toISOString(),
    payload: {
      sealed: await sealMessage(b, { [alice]: a.keys, [bob]: b.keys }, context, {
        text: 'hello',
        files: [],
        size: null,
      }),
    },
  } as unknown as Message;
  expect((await service.open(alice, row)).unverified).toBe(true);
  await service.verify(alice, bob, status.peers[0].fingerprint!, room);
  expect(service.revision()).toBe(0);
  expect(service.verificationRevision()).toBe(1);
  const other = await service.inspect(alice, 'another');
  expect(other.peers[0].verified).toBe(true);
  expect((await service.open(alice, row)).unverified).toBe(false);
  await expect(
    service.encrypt({ ...binding, channel_id: 'another' }, 'hi', [], null, null, other),
  ).resolves.toBeDefined();
});

it('never silently accepts a changed peer key in another chat or uploads media for it', async () => {
  const { service, b, directory, upload } = await setup();
  directory[bob] = b.keys;
  const old = await service.inspect(alice, room);
  directory[bob] = (await createIdentity(bob)).identity.keys;
  const next = await service.inspect(alice, 'another');
  const peer = next.peers[0];
  expect(peer).toMatchObject({ verified: false, changed: true });
  await expect(
    service.encrypt(
      { ...binding, channel_id: 'another' },
      'private',
      [
        {
          photo: {
            blob: new Blob(['demo'], { type: 'image/jpeg' }),
            width: 2,
            height: 2,
            ext: 'jpg',
          },
        },
      ],
      null,
      60,
      next,
    ),
  ).rejects.toThrow('Check the chat keys');
  expect(upload).not.toHaveBeenCalled();
  await service.verify(alice, bob, peer.fingerprint!, 'another');
  await expect(service.encrypt(binding, 'old directory', [], null, null, old)).rejects.toThrow(
    'Check the chat keys',
  );
  expect((await service.inspect(alice, room)).peers[0]).toMatchObject({
    verified: true,
    changed: false,
  });
});

it('refuses to send from an account without a registered key', async () => {
  const { service, directory } = await setup();
  directory[alice] = null;
  const status = await service.inspect(alice, room);
  await expect(service.encrypt(binding, 'text', [], null, 60, status)).rejects.toThrow(
    'Set up encryption first',
  );
});

it('retains verified history across rotation and rejects invalid attachment paths', async () => {
  const { service, a, b, verify } = await setup();
  await verify(b.keys);
  const context = { ...binding, sender_id: bob };
  const row = async (files: unknown[]) =>
    ({
      ...context,
      kind: 'user',
      created_at: new Date(Date.now() - 10000).toISOString(),
      payload: {
        sealed: await sealMessage(b, { [alice]: a.keys, [bob]: b.keys }, context, {
          text: 'earlier',
          files,
          size: null,
        }),
      },
    }) as unknown as Message;
  const earlier = await row([]);
  expect((await service.open(alice, earlier)).earlierKey).toBe(false);
  await expect(
    service.open(
      alice,
      await row([{ path: 'elsewhere', mime: 'image/jpeg', w: 1, h: 1, key: 'a'.repeat(43) }]),
    ),
  ).rejects.toThrow('Invalid attachment');
  await verify((await createIdentity(bob)).identity.keys);
  expect(await service.open(alice, earlier)).toMatchObject({ text: 'earlier', earlierKey: true });
  await service.forget(alice);
  await expect(service.open(alice, earlier)).rejects.toThrow();
});

it('clears only the submitted encrypted draft and preserves a newer edit', async () => {
  const { service, local } = await setup();
  service.saveDraft(alice, room, 'private text');
  expect(await service.readDraft(alice, room)).toBe('private text');
  expect(String(local.get('draft/alice/room'))).not.toContain('private text');
  const submitted = service.submittedDraft(alice, room, 'private text');
  service.saveDraft(alice, room, 'next edit');
  await service.clearSubmittedDraft(alice, room, (await submitted)!);
  expect(await service.readDraft(alice, room)).toBe('next edit');
  await service.clearSubmittedDraft(
    alice,
    room,
    (await service.submittedDraft(alice, room, 'next edit'))!,
  );
  expect(await service.readDraft(alice, room)).toBe('');
});

it('hides an exact submitted snapshot from previews and keeps a fresh draft of the same text', async () => {
  const { service, local } = await setup();
  service.saveDraft(alice, room, 'draft written again');
  const snapshot = (await service.submittedDraft(alice, room, 'draft written again'))!;
  const submitted = new Set([snapshot]);
  expect(await service.readDraft(alice, room, submitted)).toBe('');
  expect(local.get('draft/alice/room')).toBe(snapshot);
  service.saveDraft(alice, room, 'draft written again');
  expect(await service.readDraft(alice, room, submitted)).toBe('draft written again');
});

it('restores a refused draft without overwriting newer edits in another tab', async () => {
  const { service } = await setup();
  service.saveDraft(alice, room, 'first');
  const body = (await service.submittedDraft(alice, room, 'first'))!;
  await service.clearSubmittedDraft(alice, room, body);
  await service.restoreRefusedDraft(alice, room, body);
  expect(await service.readDraft(alice, room)).toBe('first');
  await service.clearSubmittedDraft(alice, room, body);
  service.saveDraft(alice, room, 'newer');
  await service.restoreRefusedDraft(alice, room, body);
  expect(await service.readDraft(alice, room)).toBe('newer');
});

it('starts the retry window after upload and recovers pending media using only local ciphertext', async () => {
  const { service, b, verify, upload, local } = await setup();
  await verify(b.keys);
  const started = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(started);
  upload.mockImplementationOnce(async () => {
    clock.mockReturnValue(started + 65000);
    return { error: null };
  });
  const photo = {
    blob: new Blob(['demo attachment'], { type: 'image/jpeg' }),
    width: 2,
    height: 2,
    ext: 'jpg' as const,
  };
  try {
    const payload = await service.encrypt(
      binding,
      'keep me',
      [{ photo }],
      null,
      60,
      await service.inspect(alice, room),
    );
    expect(payload.deadline).toEqual(started + 125000);
    const key = 'upload/alice/' + payload.paths[0];
    const held = local.get(key) as { blob: Blob };
    expect(await held.blob.text()).not.toContain('demo attachment');
    const row = { ...binding, kind: 'user', payload } as unknown as Message;
    const recovered = await service.recover(alice, row);
    expect(await recovered.media[0]?.photo?.blob.text()).toBe('demo attachment');
    expect(recovered.text).toBe('keep me');
    service.releaseUploads(row);
    expect(local.has(key)).toBe(false);
  } finally {
    clock.mockRestore();
  }
});

it('keeps the original readers inside a saved draft and matches the submitted text independently', async () => {
  const { service, local } = await setup();
  const readers = { bob: 'bob-fingerprint' };
  service.saveDraft(alice, room, 'private caption', readers);
  expect(await service.readComposerDraft(alice, room)).toEqual({
    text: 'private caption',
    readers,
  });
  expect(await service.readDraft(alice, room)).toBe('private caption');
  const snapshot = await service.submittedDraft(alice, room, 'private caption');
  expect(snapshot).toBe(local.get('draft/alice/room'));
  expect(snapshot).not.toContain('private caption');
  expect(snapshot).not.toContain('bob-fingerprint');
  expect(await service.submittedDraft(alice, room, 'different text')).toBeUndefined();
  local.set('draft/bob/room', snapshot);
  await expect(service.readComposerDraft(bob, room)).rejects.toThrow();
  service.saveDraft(alice, room, 'private caption', {});
  await service.clearSubmittedDraft(alice, room, snapshot!);
  expect(await service.readComposerDraft(alice, room)).toEqual({
    text: 'private caption',
    readers: {},
  });
  service.saveDraft(alice, room, 'earlier format');
  expect(await service.readComposerDraft(alice, room)).toEqual({ text: 'earlier format' });
});

it('reads an encrypted draft after rotation while the earlier key is retained', async () => {
  const { service, local } = await setup();
  service.saveDraft(alice, room, 'unfinished text');
  expect(await service.readDraft(alice, room)).toBe('unfinished text');
  const draft = local.get('draft/alice/room');

  const next = await service.prepare(alice, null);
  await next.save();
  expect(local.get('identity/alice')).toHaveLength(2);
  expect(await service.readDraft(alice, room)).toBe('unfinished text');
  expect(local.get('draft/alice/room')).toBe(draft);

  local.set('draft/alice/other', draft);
  await expect(service.readDraft(alice, 'other')).rejects.toThrow('Cannot open this draft');

  await service.forget(alice);
  await expect(service.readDraft(alice, room)).rejects.toThrow('Restore your key');
  expect(local.get('draft/alice/room')).toBe(draft);
});

it('keeps the approved audience when a parallel key dialog sees a new member key', async () => {
  const { service, a, b, directory } = await setup();
  const onlyMe = await service.inspect(alice, room);
  directory[bob] = b.keys;
  const updated = await service.inspect(alice, room);
  const sent = await service.encrypt(binding, 'private', [], null, null, onlyMe);
  expect(sent.roster[bob]).toBeNull();
  await expect(openMessage(b, bob, a.keys, binding, sent.sealed)).rejects.toThrow('recipient');
  await expect(
    service.encrypt({ ...binding, channel_id: 'other' }, 'private', [], null, null, updated),
  ).rejects.toThrow('Refresh chat keys');
});

it('opens a departed sender’s signed history without trusting them for new messages', async () => {
  const { service, a, b, directory, local } = await setup();
  const context = { ...binding, sender_id: bob };
  const sealed = await sealMessage(b, { [alice]: a.keys, [bob]: b.keys }, context, {
    text: 'before leaving',
    files: [],
    size: null,
  });
  const row = {
    ...context,
    kind: 'user',
    created_at: new Date().toISOString(),
    payload: { sealed, sender_sig: b.keys.sig },
  } as unknown as Message;
  await expect(service.open(alice, row)).rejects.toThrow('Check chat keys');
  delete directory[bob];
  const status = await service.inspect(alice, room);
  expect(await service.open(alice, row)).toMatchObject({
    text: 'before leaving',
    unverified: true,
  });
  expect(local.has('peer/alice/bob')).toBe(false);
  expect((await service.encrypt(binding, 'next', [], null, null, status)).roster).toEqual({
    alice: a.keys,
  });
  await expect(
    service.open(alice, { ...row, payload: { sealed, sender_sig: a.keys.sig } }),
  ).rejects.toThrow('Cannot open');
  // A local pin always wins, even after the contact leaves again.
  directory[bob] = (await createIdentity(bob)).identity.keys;
  await service.inspect(alice, room);
  await expect(service.open(alice, row)).rejects.toThrow('Cannot open');
  delete directory[bob];
  await service.inspect(alice, room);
  await expect(service.open(alice, row)).rejects.toThrow('Cannot open');
});

it('bounds a stalled send and exposes the missing response as retryable', async () => {
  const { service } = await setup();
  const controller = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
  let start!: () => void;
  const started = new Promise<void>((resolve) => (start = resolve));
  const rpc = vi.spyOn(TestBed.inject(SUPABASE), 'rpc').mockReturnValue({
    abortSignal: (signal: AbortSignal) => ({
      setHeader: () =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () =>
            resolve({ status: 0, error: { message: 'Timed out' } }),
          );
          start();
        }),
    }),
  } as never);
  try {
    const row = {
      ...binding,
      kind: 'user',
      payload: { sealed: 'sealed', deadline: Date.now() + 60_000 },
    } as unknown as Message;
    const pending = service.deliver(row);
    await started;
    expect(timeout).toHaveBeenCalledWith(30_000);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ status: 0 });
  } finally {
    timeout.mockRestore();
    rpc.mockRestore();
  }
});

it('stops waiting for an upload without preparing a message or caching the file', async () => {
  const { service, upload, local } = await setup();
  let start!: () => void;
  const started = new Promise<void>((resolve) => (start = resolve));
  upload.mockImplementationOnce(() => {
    start();
    return new Promise(() => {});
  });
  const photo = {
    blob: new Blob(['photo'], { type: 'image/jpeg' }),
    width: 2,
    height: 2,
    ext: 'jpg' as const,
  };
  const status = await service.inspect(alice, room);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const result = expect(
      service.encrypt(binding, '', [{ photo }], null, null, status),
    ).rejects.toThrow('upload timed out');
    await started;
    await vi.advanceTimersByTimeAsync(120_000);
    await result;
    expect([...local.keys()].some((k) => k.startsWith('upload/'))).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it('encrypts the queued scoring answer for its sender and sends it only to the atomic scoring RPC', async () => {
  const { service, a, b, verify, write } = await setup();
  await verify(b.keys);
  const photo = {
    blob: new Blob(['private photo'], { type: 'image/jpeg' }),
    width: 2,
    height: 2,
    ext: 'jpg' as const,
  };
  const gamble = {
    question: 'Pick a team',
    option_a: 'Wildcats',
    option_b: 'Wolves',
    correct: 1 as const,
  };
  const payload = await service.encrypt(
    binding,
    '',
    [{ photo }],
    null,
    null,
    await service.inspect(alice, room),
    { gamble, queueOffline: true },
  );
  const row = { ...sentRow(payload), gift: true };
  expect(payload.gamble).toEqual(expect.any(String));
  expect(JSON.stringify(row)).not.toContain('Wildcats');
  const opened = await openMessage(b, bob, a.keys, binding, payload.sealed);
  expect(JSON.stringify(opened)).not.toContain('Wildcats');
  await expect(service.queuedGamble(alice, row)).resolves.toEqual(gamble);
  await expect(service.deliver({ ...row, client_id: 'different' })).rejects.toThrow();
  expect(write).not.toHaveBeenCalled();
  await service.deliver(row);
  await service.deliver(row);
  expect(write).toHaveBeenCalledTimes(2);
  expect(write.mock.calls[0]).toEqual(write.mock.calls[1]);
  expect(write).toHaveBeenCalledWith(
    'send_sealed_message',
    expect.objectContaining({
      p_gamble: gamble,
      p_photo: true,
      p_visual: true,
      p_gift: true,
      p_view_once: false,
      p_envelope: payload.sealed,
      p_paths: payload.paths,
    }),
  );
  expect(JSON.stringify(write.mock.calls)).not.toContain('private photo');
  expect(JSON.stringify(write.mock.calls)).not.toContain(payload.gamble);
});

it('keeps disappearing media sealed and verifies its opening policy before display', async () => {
  const { service, verify, b, write, download } = await setup();
  await verify(b.keys);
  const photo = {
    blob: new Blob(['disappearing bytes'], { type: 'image/jpeg' }),
    width: 2,
    height: 2,
    ext: 'jpg' as const,
  };
  const payload = await service.encrypt(
    binding,
    '',
    [{ photo }],
    null,
    null,
    await service.inspect(alice, room),
    { viewOnce: true },
  );
  const row = { ...sentRow(payload), view_once: true };
  await service.deliver(row);
  expect(write).toHaveBeenCalledWith(
    'send_sealed_message',
    expect.objectContaining({
      p_visual: true,
      p_photo: false,
      p_gift: false,
      p_view_once: true,
      p_envelope: payload.sealed,
      p_paths: payload.paths,
    }),
  );
  expect(JSON.stringify(write.mock.calls)).not.toContain('disappearing bytes');
  await expect(service.open(alice, { ...row, view_once: false })).rejects.toThrow(
    'Photo policy changed',
  );
  await expect(service.open(alice, row)).resolves.toMatchObject({ viewOnce: true, text: '' });
  expect(download).not.toHaveBeenCalled();
});

it('rejects attempts to deliver an unsealed message or an expired request', async () => {
  const { service, write } = await setup();
  const payload = await service.encrypt(
    binding,
    'temporary',
    [],
    null,
    60,
    await service.inspect(alice, room),
  );
  await expect(service.deliver({ ...sentRow(payload), payload: {}, body: 'text' })).rejects.toThrow(
    'Expected encrypted message',
  );
  await expect(service.deliver(sentRow({ ...payload, deadline: Date.now() - 1 }))).rejects.toThrow(
    'Retry expired',
  );
  expect(write).not.toHaveBeenCalled();
});
