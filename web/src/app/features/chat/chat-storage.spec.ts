import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from './chat.data';
import {
  clearDraft,
  outboxAdd,
  outboxFor,
  outboxRemove,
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

  it('retries legacy messages for the recorded sender and preserves other entries', () => {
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
    expect(() => writeDraft('alice', 'chat', 'Hello')).not.toThrow();
    expect(() => clearDraft('alice', 'chat')).not.toThrow();
    expect(() => outboxAdd('alice', message('alice'))).not.toThrow();
    expect(() => outboxRemove('alice', 'client-id')).not.toThrow();
    expect(outboxFor('alice', 'chat')).toEqual([]);
  });

  it('drops timed sends after their deadline, including legacy queue entries', () => {
    const elapsed = message('alice', { expires_at: new Date(Date.now() - 1000).toISOString() });
    localStorage.setItem('gg-outbox', JSON.stringify([elapsed]));
    outboxAdd('alice', elapsed);
    expect(outboxFor('alice', 'chat')).toEqual([]);
    expect(localStorage.getItem('gg-outbox')).toBeNull();
    expect(localStorage.getItem('gg-outbox:alice')).toBeNull();
  });
});
