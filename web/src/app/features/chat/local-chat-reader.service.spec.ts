import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { SUPABASE } from '../../core/supabase';
import { ChatData, type ChannelOverview, type Message } from './chat.data';
import { LocalChatReader } from './local-chat-reader.service';
import { SealedChatService } from './sealed-chat.service';

function message(id: string, updates: Partial<Message> = {}): Message {
  return {
    id,
    channel_id: 'wanted',
    sender_id: 'bob',
    kind: 'user',
    body: 'Encrypted message',
    created_at: '2026-12-22T13:00:00Z',
    updated_at: '2026-12-22T13:00:00Z',
    deleted_at: null,
    expires_at: null,
    payload: { sealed: 'opaque' },
    ...updates,
  } as Message;
}

function setup(rows: Message[]) {
  const calls: unknown[][] = [];
  const query = {
    then: (resolve: (value: { data: Message[]; error: null }) => unknown) =>
      Promise.resolve({ data: rows, error: null }).then(resolve),
  };
  Object.assign(
    query,
    Object.fromEntries(
      ['select', 'eq', 'is', 'order', 'limit', 'setHeader', 'abortSignal', 'or', 'in'].map(
        (method) => [
          method,
          (...args: unknown[]) => {
            calls.push([method, ...args]);
            return query;
          },
        ],
      ),
    ),
  );
  const inspect = vi.fn(async (_user: string, _channel: string) => {});
  const open = vi.fn(async (_user: string, row: Message) => ({
    text: 'secret term in ' + row.id,
    files: [],
  }));
  TestBed.configureTestingModule({
    providers: [
      { provide: SUPABASE, useValue: { from: () => query } },
      { provide: ChatData, useValue: { senderAuthorization: async () => 'Bearer account-token' } },
      { provide: SealedChatService, useValue: { inspect, open } },
    ],
  });
  return { reader: TestBed.inject(LocalChatReader), calls, inspect, open };
}

const scope = { user: 'alice', club: 'club', channels: new Set(['wanted']), channel: 'wanted' };

it('matches plaintext and decrypted messages locally without requesting the search terms', async () => {
  const { reader, calls, inspect, open } = setup([
    message('sealed'),
    message('plain', { body: 'A secret term in earlier history', payload: {} }),
    message('deleted', { deleted_at: '2026-12-22T13:01:00Z' }),
    message('expired', { expires_at: '2000-01-01T00:00:00Z' }),
    message('other', { channel_id: 'other' }),
  ]);
  const result = await reader.searchPage(scope, 'secret term');
  expect(result.hits.map((hit) => hit.id)).toEqual(['sealed', 'plain']);
  expect(calls).toContainEqual(['eq', 'channel_id', 'wanted']);
  expect(calls).toContainEqual(['setHeader', 'Authorization', 'Bearer account-token']);
  expect(JSON.stringify(calls)).not.toContain('secret term');
  expect(inspect).toHaveBeenCalledExactlyOnceWith('alice', 'wanted');
  expect(open).toHaveBeenCalledTimes(1);
});

it('skips previously decrypted results when channel membership cannot be confirmed', async () => {
  const row = message('sealed');
  const { reader, inspect } = setup([row]);
  const { hits } = await reader.searchPage(scope, 'secret term');
  expect(hits.length).toBe(1);
  inspect.mockRejectedValue(new Error('Channel not found'));
  await expect(reader.refreshHits(scope, hits, 'secret term')).resolves.toEqual([]);
});

it('returns a cursor from the last checked row even when no messages match', async () => {
  const rows = Array.from({ length: 41 }, (_, i) => message(String(i), { payload: {} }));
  const { reader, calls } = setup(rows);
  const batch = await reader.searchPage(scope, 'no match');
  expect(batch.hits).toEqual([]);
  expect(batch.next).toEqual({ created_at: rows[39].created_at, id: rows[39].id });
  await reader.searchPage(scope, 'no match', batch.next);
  expect(calls).toContainEqual(['or', expect.stringContaining('id.lt.39')]);
});

it('does not open a disappearing message as a chat-list preview', async () => {
  const row = message('sealed');
  const { reader, calls } = setup([row]);
  const channel = {
    id: 'wanted',
    is_member: true,
    expires_at: null,
    last_message: { body: '⏱ Self-destructing message' },
  } as ChannelOverview;
  await expect(reader.preview('alice', channel)).resolves.toBeNull();
  expect(calls).toEqual([]);
});
