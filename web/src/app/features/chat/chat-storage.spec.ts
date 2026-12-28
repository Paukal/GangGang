import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from './chat.data';
import {
  clearDraft,
  clearMatchingLegacyDraft,
  outboxAdd,
  outboxFor,
  restoreQueued,
  outboxRemove,
  outboxSubmittedDrafts,
  purgeLegacyDrafts,
  purgeAccountLegacyDrafts,
  readDraft,
  writeDraft,
} from './chat-storage';

function message(sender: string | null, overrides: Partial<Message> = {}): Message {
  const now = new Date().toISOString();
  return {
    body: 'Queued message',
    channel_id: 'chat',
    client_id: 'client-id',
    club_id: 'club',
    created_at: now,
    deleted_at: null,
    edited_at: null,
    emoji_size: null,
    expires_at: null,
    forwarded: false,
    gift: false,
    opened_by: [],
    view_once: false,
    id: 'client-id',
    kind: 'user',
    live_until: null,
    sealed_live_until: null,
    location: null,
    mentions: [],
    payload: {},
    photos: [],
    pinned_at: null,
    pinned_by: null,
    reply_to: null,
    sender_id: sender,
    updated_at: now,
    ...overrides,
  };
}

describe('chat storage', () => {
  beforeEach(() => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    const stored = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      get length() {
        return stored.size;
      },
      key: (index: number) => [...stored.keys()][index] ?? null,
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('only reads and clears a draft for its account and chat', () => {
    localStorage.setItem('gg-draft:chat', 'Old draft with no owner');
    writeDraft('alice', 'chat', '  A private note  ');
    writeDraft('bob', 'chat', 'A different note');
    expect(readDraft('', 'chat')).toBe('');
    expect(readDraft('carol', 'chat')).toBe('');
    expect(readDraft('alice', 'other')).toBe('');
    expect(readDraft('alice', 'chat')).toBe('  A private note  ');
    clearDraft('alice', 'chat');
    expect(readDraft('alice', 'chat')).toBe('');
    expect(readDraft('bob', 'chat')).toBe('A different note');
    expect(localStorage.getItem('gg-draft:chat')).toBe('Old draft with no owner');
  });

  it('purges all legacy drafts without deleting other storage', () => {
    const general = 'ea5c4252-53a1-4138-8ba0-0b0a60216c12';
    const other = '006d1950-c103-43d2-8e06-e3b8531e0360';
    localStorage.setItem(`gg-draft:${general}`, 'Old draft');
    localStorage.setItem(`gg-draft:${other}`, 'Another old draft');
    localStorage.setItem('gg-draft:settings', 'Other local value');
    localStorage.setItem('gg-outbox', '[]');
    writeDraft('alice', general, 'Current draft');

    purgeLegacyDrafts();
    purgeLegacyDrafts();

    expect(localStorage.getItem(`gg-draft:${general}`)).toBeNull();
    expect(localStorage.getItem(`gg-draft:${other}`)).toBeNull();
    expect(localStorage.getItem('gg-draft:settings')).toBe('Other local value');
    expect(localStorage.getItem('gg-outbox')).toBe('[]');
    expect(readDraft('alice', general)).toBe('Current draft');
  });

  it('clears only unchanged migrated drafts and purges only the owner’s legacy drafts', () => {
    writeDraft('alice', 'chat', 'new edit');
    writeDraft('alice', 'other', 'unsent');
    writeDraft('bob', 'chat', 'different account');
    const sealed = 'gg-sealed-outbox:alice';
    localStorage.setItem(sealed, '[]');
    clearMatchingLegacyDraft('alice', 'chat', 'stale edit');
    expect(readDraft('alice', 'chat')).toBe('new edit');
    clearMatchingLegacyDraft('alice', 'chat', 'new edit');
    expect(readDraft('alice', 'chat')).toBe('');
    expect(purgeAccountLegacyDrafts('alice')).toBe(true);
    expect(readDraft('alice', 'other')).toBe('');
    expect(readDraft('bob', 'chat')).toBe('different account');
    expect(localStorage.getItem(sealed)).toBe('[]');
  });

  it.each(['throw', 'ignore'])(
    'reports %s on a draft removal and still clears the others',
    (mode) => {
      writeDraft('alice', 'one', 'first');
      writeDraft('alice', 'two', 'second');
      writeDraft('bob', 'one', 'other');
      vi.spyOn(localStorage, 'removeItem').mockImplementationOnce(() => {
        if (mode === 'throw') throw new Error('storage disabled');
      });
      expect(purgeAccountLegacyDrafts('alice')).toBe(false);
      expect(readDraft('alice', 'one')).toBe('first');
      expect(readDraft('alice', 'two')).toBe('');
      expect(readDraft('bob', 'one')).toBe('other');
    },
  );

  it('deduplicates within one account and does not persist local state', async () => {
    const alice = message('alice');
    const bob = message('bob');
    await outboxAdd('alice', { ...alice, pending: true, localPhotos: [{ url: 'blob:local' }] });
    await outboxAdd('bob', bob);
    await outboxAdd('bob', alice);
    expect(await outboxFor('alice', 'chat')).toEqual([alice]);
    expect(await outboxFor('bob', 'chat')).toEqual([bob]);
    expect(await outboxFor('alice', 'other')).toEqual([]);
    await outboxAdd('alice', { ...alice, body: 'Replaced' });
    expect(await outboxFor('alice', 'chat')).toEqual([{ ...alice, body: 'Replaced' }]);
    await outboxRemove('alice', alice.client_id!);
    expect(await outboxFor('alice', 'chat')).toEqual([]);
    expect(await outboxFor('bob', 'chat')).toEqual([bob]);
  });

  it('keeps new queues invisible to older tabs and still finds the 7.9 outbox', async () => {
    const old = message('alice');
    const queued = message('alice', {
      client_id: 'new',
      body: 'Encrypted message',
      payload: { sealed: 'cipher' },
    });
    localStorage.setItem('gg-outbox:alice', JSON.stringify([old]));
    await outboxAdd('alice', { ...queued, blocked: true });
    expect(localStorage.getItem('gg-outbox')).toBeNull();
    expect(JSON.parse(localStorage.getItem('gg-outbox:alice')!)).toEqual([old]);
    expect(await outboxFor('alice', 'chat')).toEqual([old, { ...queued, blocked: true }]);
    await outboxRemove('alice', old.client_id!);
    expect(localStorage.getItem('gg-outbox:alice')).toBeNull();
    expect(await outboxFor('alice', 'chat')).toEqual([{ ...queued, blocked: true }]);
  });

  it('reads legacy messages for the recorded sender and preserves other entries', async () => {
    const alice = message('alice');
    const bob = message('bob');
    const unattributed = message(null);
    const expired = message('alice', {
      client_id: 'expired',
      created_at: new Date(Date.now() - 4 * 24 * 60 * 60 * 1000).toISOString(),
    });
    localStorage.setItem('gg-outbox', JSON.stringify([alice, bob, unattributed, expired]));

    expect(await outboxFor('', 'chat')).toEqual([]);
    expect(await restoreQueued('alice', 'chat')).toEqual([alice]);
    await outboxAdd('alice', { ...alice, body: 'Replaced' });
    expect(await outboxFor('alice', 'chat')).toEqual([{ ...alice, body: 'Replaced' }]);
    await outboxRemove('alice', alice.client_id!);
    expect(await outboxFor('alice', 'chat')).toEqual([]);
    expect(await outboxFor('bob', 'chat')).toEqual([bob]);
    expect(JSON.parse(localStorage.getItem('gg-outbox')!)).toEqual([bob, unattributed]);
  });

  it('keeps chat usable with malformed or unavailable browser storage', async () => {
    localStorage.setItem('gg-outbox', '{"unexpected":true}');
    expect(await outboxFor('alice', 'chat')).toEqual([]);
    vi.stubGlobal('localStorage', {
      get length() {
        throw new Error('Storage blocked');
      },
      getItem: () => {
        throw new Error('Storage blocked');
      },
      setItem: () => {
        throw new Error('Storage blocked');
      },
      removeItem: () => {
        throw new Error('Storage blocked');
      },
    });
    expect(readDraft('alice', 'chat')).toBe('');
    expect(() => purgeLegacyDrafts()).not.toThrow();
    expect(() => writeDraft('alice', 'chat', 'Hello')).not.toThrow();
    expect(() => clearDraft('alice', 'chat')).not.toThrow();
    vi.stubGlobal('indexedDB', undefined);
    expect(await outboxAdd('alice', message('alice'))).toBe(false);
    expect(await outboxRemove('alice', 'client-id')).toBe(false);
    await expect(outboxFor('alice', 'chat')).rejects.toThrow();
  });

  it('only clears a matching submitted draft in the chat being reopened', async () => {
    await outboxAdd('alice', { ...message('alice'), draftCiphertext: 'snapshot' });
    const clear = vi.fn();
    await restoreQueued('alice', 'other', undefined, clear);
    expect(clear).not.toHaveBeenCalled();
    await restoreQueued('alice', 'chat', undefined, clear);
    expect(clear).toHaveBeenCalledExactlyOnceWith('chat', 'snapshot');
  });

  it('reads submitted snapshots without pruning expired rows or consuming notices', async () => {
    const sealed = 'gg-sealed-outbox:alice';
    const elapsed = new Date(Date.now() - 1000).toISOString();
    const queued = [
      { ...message('alice', { expires_at: elapsed }), draftCiphertext: 'expired snapshot' },
      {
        ...message('alice', { channel_id: 'other', client_id: 'other' }),
        draftCiphertext: 'other snapshot',
      },
      { ...message('bob'), draftCiphertext: 'foreign snapshot' },
    ];
    const legacy = JSON.stringify([{ ...message('alice'), draftCiphertext: 'legacy snapshot' }]);
    localStorage.setItem(sealed, JSON.stringify(queued));
    localStorage.setItem('gg-outbox:alice', legacy);

    expect(await outboxSubmittedDrafts('alice')).toEqual(
      new Map([
        ['chat', new Set(['expired snapshot'])],
        ['other', new Set(['other snapshot'])],
      ]),
    );
    expect(localStorage.getItem(sealed)).toBe(JSON.stringify(queued));
    expect(localStorage.getItem('gg-outbox:alice')).toBe(legacy);
    const expired = vi.fn();
    const clear = vi.fn();
    await restoreQueued('alice', 'chat', expired, clear);
    expect(expired).toHaveBeenCalledExactlyOnceWith(['client-id']);
    expect(clear).toHaveBeenCalledExactlyOnceWith('chat', 'expired snapshot');
  });

  it('retires an expired snapshot from a different chat on restore', async () => {
    const clear = vi.fn();
    const expired = vi.fn();
    await outboxAdd('alice', {
      ...message('alice', { expires_at: new Date(Date.now() - 1000).toISOString() }),
      draftCiphertext: 'snapshot',
    });
    expect(await restoreQueued('alice', 'other', expired, clear)).toEqual([]);
    expect(expired).toHaveBeenCalledWith(['client-id']);
    expect(clear).toHaveBeenCalledExactlyOnceWith('chat', 'snapshot');
  });

  it('retires an aged snapshot with its queue row, even when a different chat opens', async () => {
    const clear = vi.fn();
    await outboxAdd('alice', {
      ...message('alice', { created_at: new Date(Date.now() - 4 * 86400_000).toISOString() }),
      draftCiphertext: 'aged snapshot',
    });
    expect(await restoreQueued('alice', 'other')).toEqual([]);
    expect((await outboxSubmittedDrafts('alice')).get('chat')).toEqual(new Set(['aged snapshot']));
    expect(await restoreQueued('alice', 'other', undefined, clear)).toEqual([]);
    expect(clear).toHaveBeenCalledExactlyOnceWith('chat', 'aged snapshot');
    expect((await outboxSubmittedDrafts('alice')).has('chat')).toBe(false);
  });

  it('reports an expired timer even when a different chat opens first', async () => {
    const expired = vi.fn();
    await outboxAdd(
      'alice',
      message('alice', { expires_at: new Date(Date.now() - 1000).toISOString() }),
    );
    expect(await restoreQueued('alice', 'other', expired)).toEqual([]);
    expect(expired).toHaveBeenCalledWith(['client-id']);
    expect(await restoreQueued('alice', 'chat', expired)).toEqual([]);
    expect(expired).toHaveBeenCalledTimes(1);
  });

  it('drops timed sends after their deadline, including legacy queue entries', async () => {
    const elapsed = message('alice', { expires_at: new Date(Date.now() - 1000).toISOString() });
    localStorage.setItem('gg-outbox', JSON.stringify([elapsed]));
    await outboxAdd('alice', elapsed);
    const expired = vi.fn();
    expect(await restoreQueued('alice', 'chat', expired)).toEqual([]);
    expect(expired).toHaveBeenCalledWith(['client-id']);
    expect(await restoreQueued('alice', 'chat', expired)).toEqual([]);
    expect(expired).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('gg-outbox')).toBeNull();
    expect(localStorage.getItem('gg-outbox:alice')).toBeNull();
    expect(localStorage.getItem('gg-sealed-outbox:alice')).toBeNull();
  });

  it('commits simultaneous sends, removals and expiry cleanup without stale snapshots', async () => {
    const first = message('alice');
    await outboxAdd('alice', first);
    await outboxAdd(
      'alice',
      message('alice', { client_id: 'elapsed', expires_at: new Date(0).toISOString() }),
    );
    const sends = Array.from({ length: 40 }, (_, i) =>
      message('alice', { client_id: 'send-' + i }),
    );
    const saved = await Promise.all([
      ...sends.map((row) => outboxAdd('alice', row)),
      outboxRemove('alice', first.client_id!),
      restoreQueued('alice', 'chat'),
    ]);
    expect(saved.slice(0, 41)).toEqual(Array(41).fill(true));
    expect((await outboxFor('alice', 'chat')).map((row) => row.client_id).sort()).toEqual(
      sends.map((row) => row.client_id).sort(),
    );
    expect(await outboxAdd('alice', { ...first, blocked: true }, first.client_id)).toBe(false);
    expect(localStorage.getItem('gg-sealed-outbox:alice')).toBeNull();
  });

  it('serializes competing writes with IndexedDB when Web Locks are unavailable', async () => {
    vi.stubGlobal('navigator', {});
    const first = message('alice');
    const second = message('alice', { client_id: 'second' });
    expect(await Promise.all([outboxAdd('alice', first), outboxAdd('alice', second)])).toEqual([
      true,
      true,
    ]);
    expect(await outboxFor('alice', 'chat')).toHaveLength(2);
    const replacement = message('alice', { client_id: 'replacement' });
    await Promise.all([
      outboxRemove('alice', first.client_id!),
      outboxAdd('alice', replacement, second.client_id),
    ]);
    expect(await outboxFor('alice', 'chat')).toEqual([replacement]);
    expect(await outboxAdd('alice', first, second.client_id)).toBe(false);
  });

  it('lets just one tab replace a legacy message when Web Locks are unavailable', async () => {
    vi.stubGlobal('navigator', {});
    const original = message('alice');
    const other = message('bob');
    localStorage.setItem('gg-outbox', JSON.stringify([original, other]));
    const outcomes = await Promise.all(
      ['one', 'two'].map((client_id) =>
        outboxAdd('alice', message('alice', { client_id }), original.client_id),
      ),
    );
    expect(outcomes.filter(Boolean)).toHaveLength(1);
    expect(await outboxFor('alice', 'chat')).toHaveLength(1);
    expect(await outboxFor('bob', 'chat')).toEqual([other]);
    expect(JSON.parse(localStorage.getItem('gg-outbox')!)).toEqual([other]);
  });

  it('does not reimport a retired send if an old tab rewrites its saved snapshot', async () => {
    const original = message('alice');
    const before = JSON.stringify([original]);
    localStorage.setItem('gg-outbox', before);
    const next = message('alice', { client_id: 'new' });
    expect(await outboxAdd('alice', next, original.client_id)).toBe(true);
    localStorage.setItem('gg-outbox', before);
    expect(
      await outboxAdd('alice', message('alice', { client_id: 'double' }), original.client_id),
    ).toBe(false);
    expect(await restoreQueued('alice', 'chat')).toEqual([next]);
    expect(localStorage.getItem('gg-outbox')).toBeNull();
  });

  it.each(['gg-outbox', 'gg-outbox:alice'])(
    'preserves the valid send when %s is unreadable',
    async (broken) => {
      const original = message('alice');
      const valid = broken === 'gg-outbox' ? 'gg-outbox:alice' : 'gg-outbox';
      localStorage.setItem(valid, JSON.stringify([original]));
      localStorage.setItem(broken, 'not JSON');
      const next = message('alice', { client_id: 'new' });
      expect(await outboxAdd('alice', next, original.client_id)).toBe(true);
      expect(await outboxFor('alice', 'chat')).toEqual([next]);
      expect(localStorage.getItem(broken)).toBe('not JSON');
    },
  );

  it('retains the original through database failures without falling back to an unsafe write', async () => {
    const first = message('alice');
    await outboxAdd('alice', first);
    const offline = vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(await outboxAdd('alice', message('alice', { client_id: 'new' }), first.client_id)).toBe(
      false,
    );
    expect(await outboxRemove('alice', first.client_id!)).toBe(false);
    offline.mockRestore();
    expect(await outboxFor('alice', 'chat')).toEqual([first]);
  });
});
