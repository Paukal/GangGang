// @vitest-environment node
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { afterEach, vi } from 'vitest';
import {
  activePushSession,
  rememberPreviewSession,
  retirePushSession,
} from '../../core/preview-settings';

// The Angular web test config has no Node declarations. This suite runs in Node 22.
const node = (
  globalThis as typeof globalThis & {
    process: { getBuiltinModule(name: string): unknown };
  }
).process;
const { readFileSync } = node.getBuiltinModule('node:fs') as {
  readFileSync(path: string, encoding: 'utf8'): string;
};
const { runInNewContext } = node.getBuiltinModule('node:vm') as {
  runInNewContext(source: string, context: object): void;
};
const worker = readFileSync('public/sw.js', 'utf8');
const alert = {
  title: 'Private room',
  body: 'Encrypted message',
  tag: 'chat:room',
  data: {
    badge: 1,
    reach: 'https://example.test/reach',
    dismiss: 'https://example.test/dismiss',
    onActionClick: { reply: { operation: 'sendRequest', url: 'https://example.test/reply' } },
  },
};

function fixture() {
  const handlers: Record<string, (event: MockEvent) => void> = {};
  const notes: { title: string; tag: string; data: Record<string, unknown>; close: () => void }[] =
    [];
  const fetch = vi.fn(async () => {});
  const badge = vi.fn(async () => {});
  const preview = vi.fn(async () => 'private text');
  const self = {
    addEventListener: (event: string, handler: (event: MockEvent) => void) =>
      (handlers[event] = handler),
    navigator: { setAppBadge: badge, clearAppBadge: vi.fn(async () => {}) },
    registration: {
      showNotification: vi.fn(
        async (title: string, options: { tag: string; data: Record<string, unknown> }) => {
          notes.push({ title, tag: options.tag, data: options.data, close: vi.fn() });
        },
      ),
      getNotifications: async ({ tag }: { tag?: string } = {}) =>
        notes.filter((n) => !tag || n.tag === tag),
    },
    GangGangPreview: {
      activePushSession,
      readPreview: preview,
      previewStillAllowed: async () => true,
      previewBody: (_body: string, snippet: string) => snippet,
    },
  };
  vi.stubGlobal('indexedDB', new IDBFactory());
  runInNewContext(worker, { self, URL, crypto, fetch, setTimeout, importScripts: () => {} });
  async function send(type: string, fields: Partial<MockEvent>) {
    const tasks: Promise<unknown>[] = [];
    const stopImmediatePropagation = vi.fn();
    handlers[type]({ ...fields, stopImmediatePropagation, waitUntil: (task) => tasks.push(task) });
    await Promise.all(tasks);
    expect(stopImmediatePropagation).toHaveBeenCalledOnce();
  }
  return {
    self,
    fetch,
    badge,
    notes,
    preview,
    push: (data: unknown) => send('push', { data: { json: () => data } }),
    send,
  };
}

interface MockEvent {
  data?: { json: () => unknown };
  notification?: unknown;
  action?: string;
  stopImmediatePropagation: () => void;
  waitUntil: (task: Promise<unknown>) => void;
}
const alice = { user: 'alice', id: 'session-a', expires: Date.now() + 60000 };

afterEach(() => vi.unstubAllGlobals());

it('suppresses legacy pushes and payloads owned by another account even on the generic path', async () => {
  const { self, fetch, badge, push, preview } = fixture();
  await rememberPreviewSession(alice);
  for (const payload of [
    { notification: alert },
    { owner: 'bob', notification: alert },
    { owner: 'bob', checkin: { reach: alert.data.reach } },
    { owner: 'bob', notification: alert, preview: { user: 'bob' } },
  ])
    await push(payload);
  expect(self.registration.showNotification).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(badge).not.toHaveBeenCalled();
  expect(preview).not.toHaveBeenCalled();
});

it('resumes delivery after a reloaded client supplies its session ID', async () => {
  const { push, notes, fetch, badge } = fixture();
  const payload = { owner: alice.user, notification: alert };
  await push(payload); // Versions before the worker mirror.
  await rememberPreviewSession({ user: alice.user, expires: alice.expires });
  await push(payload); // An encrypted-preview client without a session ID.
  expect(notes).toHaveLength(0);
  expect(fetch).not.toHaveBeenCalled();
  expect(badge).not.toHaveBeenCalled();
  await rememberPreviewSession(alice);
  await push(payload);
  expect(notes).toHaveLength(1);
});

it('reports every lock-screen test for the owner while throttling ordinary receipts', async () => {
  const { push, fetch } = fixture();
  await rememberPreviewSession(alice);
  const ordinary = { owner: alice.user, notification: alert };
  const test = {
    owner: alice.user,
    notification: {
      ...alert,
      tag: 'test',
      data: { forceReach: true, reach: 'https://example.test/lock-test' },
    },
  };
  await push(ordinary);
  await push(ordinary);
  expect(fetch).toHaveBeenCalledTimes(1);
  await push(test);
  await push(test);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(fetch).toHaveBeenLastCalledWith(test.notification.data.reach, { method: 'POST' });
  await push({ ...test, owner: 'bob' });
  await retirePushSession(alice.id);
  await push(test);
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('preserves ordinary notifications for the current browser and rejects old actions after sign-out', async () => {
  const { self, fetch, notes, push, send } = fixture();
  await rememberPreviewSession({ ...alice, expires: 1 });
  await push({ owner: alice.user, notification: alert });
  expect(notes).toHaveLength(1);
  expect(self.registration.showNotification).toHaveBeenCalledWith(
    alert.title,
    expect.objectContaining({ body: alert.body }),
  );
  expect(fetch).toHaveBeenCalledTimes(1); // Reach on the valid alert.
  await rememberPreviewSession(null, alice.id);
  await rememberPreviewSession(alice); // Late token refresh from a stale tab.
  await push({ owner: alice.user, notification: alert });
  await send('notificationclose', { notification: notes[0] });
  await send('notificationclick', { notification: notes[0], action: 'reply' });
  expect(notes).toHaveLength(1);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('suppresses a preview that is still in flight when the account changes', async () => {
  const { self, fetch, push, preview } = fixture();
  await rememberPreviewSession(alice);
  preview.mockImplementationOnce(async () => {
    await rememberPreviewSession({ ...alice, user: 'bob', id: 'session-b' }, alice.id);
    return 'private text';
  });
  await push({ owner: alice.user, preview: { user: alice.user }, notification: alert });
  expect(self.registration.showNotification).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it('suppresses owner-specific pushes when the ownership bundle is unavailable', async () => {
  const { self, fetch, push } = fixture();
  await rememberPreviewSession(alice);
  Object.assign(self, { GangGangPreview: undefined });
  await push({ owner: alice.user, notification: alert });
  expect(self.registration.showNotification).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it('executes a notification button for its signed-in account', async () => {
  const { fetch, notes, push, send } = fixture();
  await rememberPreviewSession(alice);
  await push({ owner: alice.user, notification: alert });
  await send('notificationclick', { notification: notes[0], action: 'reply' });
  expect(fetch).toHaveBeenLastCalledWith('https://example.test/reply', { method: 'GET' });
});

it('deletes only the outgoing session when storage cannot write its sign-out marker', async () => {
  const { self, push } = fixture();
  await rememberPreviewSession(alice);
  const original = IDBObjectStore.prototype.put;
  const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
    this: IDBObjectStore,
    value,
    key,
  ) {
    if (Array.isArray(key) && key[0] === 'push-ended-session')
      throw new DOMException('Storage full', 'QuotaExceededError');
    return original.call(this, value, key);
  });
  try {
    const bob = { ...alice, user: 'bob', id: 'session-b' };
    await rememberPreviewSession(bob);
    expect(await retirePushSession(alice.id)).toBe(true);
    expect(await activePushSession(bob.user)).toBe(bob.id);
    expect(await retirePushSession(bob.id)).toBe(true);
    expect(await activePushSession(bob.user)).toBeNull();
    await push({ owner: bob.user, notification: alert });
    expect(self.registration.showNotification).not.toHaveBeenCalled();
  } finally {
    put.mockRestore();
  }
});

it('reports a storage failure if neither writing nor deleting is possible', async () => {
  fixture();
  await rememberPreviewSession(alice);
  const open = vi.spyOn(indexedDB, 'open').mockImplementation(() => {
    throw new DOMException('Storage inaccessible', 'InvalidStateError');
  });
  try {
    expect(await retirePushSession(alice.id)).toBe(false);
  } finally {
    open.mockRestore();
  }
});

it('mirrors the old device opt-out before granting any worker access', async () => {
  const { self, push, preview } = fixture();
  vi.stubGlobal('localStorage', { getItem: (key: string) => (key === 'gg-push-off' ? '1' : null) });
  await rememberPreviewSession(alice);
  vi.stubGlobal('localStorage', undefined);
  await push({ owner: alice.user, preview: { user: alice.user }, notification: alert });
  expect(await activePushSession(alice.user)).toBeNull();
  expect(preview).not.toHaveBeenCalled();
  expect(self.registration.showNotification).not.toHaveBeenCalled();
});
