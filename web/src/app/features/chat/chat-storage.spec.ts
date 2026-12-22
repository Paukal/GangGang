import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from './chat.data';
import {
  clearDraft,
  clearMatchingLegacyDraft,
  outboxAdd,
  outboxFor,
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

  it('deduplicates within one account and does not persist local state', () => {
    const alice = message('alice');
    const bob = message('bob');
    outboxAdd('alice', { ...alice, pending: true, localPhotos: [{ url: 'blob:local' }] });
    outboxAdd('bob', bob);
    outboxAdd('bob', alice);
    expect(outboxFor('alice', 'chat')).toEqual([alice]);
    expect(outboxFor('bob', 'chat')).toEqual([bob]);
    expect(outboxFor('alice', 'other')).toEqual([]);
    outboxAdd('alice', { ...alice, body: 'Replaced' });
    expect(outboxFor('alice', 'chat')).toEqual([{ ...alice, body: 'Replaced' }]);
    outboxRemove('alice', alice.client_id!);
    expect(outboxFor('alice', 'chat')).toEqual([]);
    expect(outboxFor('bob', 'chat')).toEqual([bob]);
  });

  it('keeps new queues invisible to older tabs and still finds the 7.9 outbox', () => {
    const old = message('alice');
    const queued = message('alice', {
      client_id: 'new',
      body: 'Encrypted message',
      payload: { sealed: 'cipher' },
    });
    localStorage.setItem('gg-outbox:alice', JSON.stringify([old]));
    outboxAdd('alice', { ...queued, blocked: true });
    expect(localStorage.getItem('gg-outbox')).toBeNull();
    expect(JSON.parse(localStorage.getItem('gg-outbox:alice')!)).toEqual([old]);
    expect(outboxFor('alice', 'chat')).toEqual([old, { ...queued, blocked: true }]);
    outboxRemove('alice', old.client_id!);
    expect(localStorage.getItem('gg-outbox:alice')).toBeNull();
    expect(outboxFor('alice', 'chat')).toEqual([{ ...queued, blocked: true }]);
  });

  it('reads legacy messages for the recorded sender and preserves other entries', () => {
    const alice = message('alice');
    const bob = message('bob');
    const unattributed = message(null);
    const expired = message('alice', {
      client_id: 'expired',
      created_at: new Date(Date.now() - 4 * 24 * 60 * 60 * 1000).toISOString(),
    });
    localStorage.setItem('gg-outbox', JSON.stringify([alice, bob, unattributed, expired]));

    expect(outboxFor('', 'chat')).toEqual([]);
    expect(outboxFor('alice', 'chat')).toEqual([alice]);
    outboxAdd('alice', { ...alice, body: 'Replaced' });
    expect(outboxFor('alice', 'chat')).toEqual([{ ...alice, body: 'Replaced' }]);
    outboxRemove('alice', alice.client_id!);
    expect(outboxFor('alice', 'chat')).toEqual([]);
    expect(outboxFor('bob', 'chat')).toEqual([bob]);
    expect(JSON.parse(localStorage.getItem('gg-outbox')!)).toEqual([bob, unattributed]);
  });

  it('keeps chat usable with malformed or unavailable browser storage', () => {
    localStorage.setItem('gg-outbox', '{"unexpected":true}');
    expect(outboxFor('alice', 'chat')).toEqual([]);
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
    expect(() => outboxAdd('alice', message('alice'))).not.toThrow();
    expect(() => outboxRemove('alice', 'client-id')).not.toThrow();
    expect(outboxFor('alice', 'chat')).toEqual([]);
  });

  it('only clears a matching submitted draft in the chat being reopened', () => {
    outboxAdd('alice', { ...message('alice'), draftCiphertext: 'snapshot' });
    const clear = vi.fn();
    outboxFor('alice', 'other', undefined, clear);
    expect(clear).not.toHaveBeenCalled();
    outboxFor('alice', 'chat', undefined, clear);
    expect(clear).toHaveBeenCalledExactlyOnceWith('chat', 'snapshot');
  });

  it('reads submitted snapshots without pruning expired rows or consuming notices', () => {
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

    expect(outboxSubmittedDrafts('alice')).toEqual(
      new Map([
        ['chat', new Set(['expired snapshot'])],
        ['other', new Set(['other snapshot'])],
      ]),
    );
    expect(localStorage.getItem(sealed)).toBe(JSON.stringify(queued));
    expect(localStorage.getItem('gg-outbox:alice')).toBe(legacy);
    const expired = vi.fn();
    const clear = vi.fn();
    outboxFor('alice', 'chat', expired, clear);
    expect(expired).toHaveBeenCalledExactlyOnceWith(['client-id']);
    expect(clear).toHaveBeenCalledExactlyOnceWith('chat', 'expired snapshot');
  });

  it('retires an expired snapshot from a different chat on restore', () => {
    const clear = vi.fn();
    const expired = vi.fn();
    outboxAdd('alice', {
      ...message('alice', { expires_at: new Date(Date.now() - 1000).toISOString() }),
      draftCiphertext: 'snapshot',
    });
    expect(outboxFor('alice', 'other', expired, clear)).toEqual([]);
    expect(expired).toHaveBeenCalledWith(['client-id']);
    expect(clear).toHaveBeenCalledExactlyOnceWith('chat', 'snapshot');
  });

  it('retires an aged snapshot with its queue row, even when a different chat opens', () => {
    const clear = vi.fn();
    outboxAdd('alice', {
      ...message('alice', { created_at: new Date(Date.now() - 4 * 86400_000).toISOString() }),
      draftCiphertext: 'aged snapshot',
    });
    expect(outboxFor('alice', 'other')).toEqual([]);
    expect(outboxSubmittedDrafts('alice').get('chat')).toEqual(new Set(['aged snapshot']));
    expect(outboxFor('alice', 'other', undefined, clear)).toEqual([]);
    expect(clear).toHaveBeenCalledExactlyOnceWith('chat', 'aged snapshot');
    expect(outboxSubmittedDrafts('alice').has('chat')).toBe(false);
  });

  it('reports an expired timer even when a different chat opens first', () => {
    const expired = vi.fn();
    outboxAdd('alice', message('alice', { expires_at: new Date(Date.now() - 1000).toISOString() }));
    expect(outboxFor('alice', 'other', expired)).toEqual([]);
    expect(expired).toHaveBeenCalledWith(['client-id']);
    expect(outboxFor('alice', 'chat', expired)).toEqual([]);
    expect(expired).toHaveBeenCalledTimes(1);
  });

  it('drops timed sends after their deadline, including legacy queue entries', () => {
    const elapsed = message('alice', { expires_at: new Date(Date.now() - 1000).toISOString() });
    localStorage.setItem('gg-outbox', JSON.stringify([elapsed]));
    outboxAdd('alice', elapsed);
    const expired = vi.fn();
    expect(outboxFor('alice', 'chat', expired)).toEqual([]);
    expect(expired).toHaveBeenCalledWith(['client-id']);
    expect(outboxFor('alice', 'chat', expired)).toEqual([]);
    expect(expired).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('gg-outbox')).toBeNull();
    expect(localStorage.getItem('gg-outbox:alice')).toBeNull();
    expect(localStorage.getItem('gg-sealed-outbox:alice')).toBeNull();
  });
});
