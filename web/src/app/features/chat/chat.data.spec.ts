// @vitest-environment node
import { Injector, runInInjectionContext } from '@angular/core';
import { createClient, type Session } from '@supabase/supabase-js';
import { vi } from 'vitest';
import { SUPABASE } from '../../core/supabase';
import { ChatData, ChatRetryExpired, ChatSessionChanged } from './chat.data';

// Use the installed SDK including its asynchronous auth lookup, with a local fetch stand-in.
function setup() {
  const requests: Headers[] = [];
  const calls: { url: string; args: Record<string, unknown> }[] = [];
  const client = createClient('https://example.supabase.co', 'placeholder', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (_url, init) => {
        calls.push({ url: String(_url), args: JSON.parse(String(init?.body)) });
        requests.push(new Headers(init?.headers));
        return Response.json({ id: 'saved' });
      },
    },
  });
  const session = (id: string) => ({
    data: { session: { user: { id }, access_token: id + '-test-token' } as Session },
    error: null,
  });
  const getSession = vi.spyOn(client.auth, 'getSession').mockResolvedValue(session('bob'));
  const injector = Injector.create({ providers: [{ provide: SUPABASE, useValue: client }] });
  const chat = runInInjectionContext(injector, () => new ChatData());
  return { chat, requests, session, getSession, calls };
}

describe('chat send identity', () => {
  it('refuses to submit the old account’s messages after a cross-tab account switch', async () => {
    const { chat, requests } = setup();
    await expect(chat.send('alice', 'room', 'queued', 'id')).rejects.toBeInstanceOf(
      ChatSessionChanged,
    );
    await expect(chat.sendBigEmoji('alice', 'room', '🙂', 2, 'id')).rejects.toBeInstanceOf(
      ChatSessionChanged,
    );
    await expect(
      chat.sendLocation('alice', 'room', { lat: 0, lng: 0, acc: 0 }, null, 'id'),
    ).rejects.toBeInstanceOf(ChatSessionChanged);
    await expect(chat.clearChannel('room', 'alice')).rejects.toBeInstanceOf(ChatSessionChanged);
    await expect(chat.edit('alice', 'id', 'edited')).rejects.toBeInstanceOf(ChatSessionChanged);
    expect(requests).toHaveLength(0);
  });

  it('keeps legacy scheduled messages with the original account', async () => {
    const { chat, requests } = setup();
    await expect(chat.scheduled('room', 'alice')).rejects.toBeInstanceOf(ChatSessionChanged);
    await expect(chat.cancelScheduled('message', 'alice')).rejects.toBeInstanceOf(
      ChatSessionChanged,
    );
    expect(requests).toHaveLength(0);
    await chat.cancelScheduled('message', 'bob');
    expect(requests[0].get('Authorization')).toBe('Bearer bob-test-token');
  });

  it('keeps the original sender when auth changes between the check and fetch', async () => {
    const { chat, requests, getSession, session } = setup();
    getSession.mockResolvedValueOnce(session('alice'));
    await chat.send('alice', 'room', 'queued', 'id');
    expect(getSession.mock.calls.length).toBeGreaterThan(1);
    expect(requests[0].get('Authorization')).toBe('Bearer alice-test-token');
    await chat.send('bob', 'room', 'next', 'id-2');
    expect(requests[1].get('Authorization')).toBe('Bearer bob-test-token');
  });

  it('does not send if the deadline passes during authorization', async () => {
    const { chat, getSession, session, requests } = setup();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    try {
      getSession.mockImplementationOnce(async () => {
        clock.mockReturnValue(61000);
        return session('bob');
      });
      await expect(
        chat.send('bob', 'room', 'temporary', 'id', [], [], false, null, 60, 61000),
      ).rejects.toBeInstanceOf(ChatRetryExpired);
      expect(requests).toHaveLength(0);
    } finally {
      clock.mockRestore();
    }
  });

  it('sends a fixed deadline to the new RPC while ordinary text uses the old one', async () => {
    const { chat, calls } = setup();
    const deadline = Date.now() + 60000;
    await chat.send('bob', 'room', 'temporary', 'id', [], [], false, null, 60, deadline);
    await chat.send('bob', 'room', 'ordinary', 'id-2');
    expect(calls[0].url).toMatch(/rpc\/send_message_before$/);
    expect(calls[0].args).toMatchObject({
      p_deadline: new Date(deadline).toISOString(),
      p_expires_in: 60,
    });
    expect(calls[1].url).toMatch(/rpc\/send_message$/);
    expect(calls[1].args).not.toHaveProperty('p_deadline');
  });

  it('keeps pasted chat keys out of search, edits and ordinary messages', async () => {
    const { chat, requests } = setup();
    const key = 'here is my ggkey1.' + 'a'.repeat(43);
    await expect(chat.search('club', key)).resolves.toEqual([]);
    await expect(chat.search('club', key.slice(0, -2))).resolves.toEqual([]);
    await expect(chat.send('bob', 'room', key, 'id')).rejects.toThrow('Share keys outside');
    await expect(chat.edit('bob', 'id', key)).rejects.toThrow('Share keys outside');
    expect(requests).toHaveLength(0);
  });
});

describe('realtime chat updates', () => {
  function realtime() {
    type Update = { eventType: 'UPDATE'; new: Record<string, unknown> };
    let dispatch = (_event: Update) => {};
    const channel = {
      on: vi.fn((_binding, _filter, callback) => {
        dispatch = callback;
        return channel;
      }),
      subscribe: vi.fn(() => channel),
    };
    const builder = {
      select: vi.fn(() => builder),
      eq: vi.fn((_column: string, _value: string) => builder),
      maybeSingle: vi.fn<() => Promise<{ data: unknown; error: unknown }>>(),
    };
    const injector = Injector.create({
      providers: [
        {
          provide: SUPABASE,
          useValue: { channel: () => channel, from: () => builder, removeChannel: vi.fn() },
        },
      ],
    });
    const chat = runInInjectionContext(injector, () => new ChatData());
    const next = vi.fn();
    const status = vi.fn();
    const sub = chat.channelChanges('room', status).subscribe(next);
    return {
      status,
      update: (row: Update['new']) => dispatch({ eventType: 'UPDATE', new: row }),
      builder,
      next,
      sub,
    };
  }
  it('rehydrates a partial row after pinning a sealed message', async () => {
    const { update, builder, next, sub } = realtime();
    const row = { id: 'm', pinned_at: 'now', payload: { sealed: 'ciphertext' } };
    builder.maybeSingle.mockResolvedValue({ data: row, error: null });
    update({ id: row.id, pinned_at: row.pinned_at });
    expect(next).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(next).toHaveBeenCalledWith(row));
    expect(builder.eq.mock.calls).toEqual([
      ['channel_id', 'room'],
      ['id', 'm'],
    ]);
    sub.unsubscribe();
  });
  it('retries a failed row read without declaring the subscription disconnected', async () => {
    vi.useFakeTimers();
    const { update, builder, next, sub, status } = realtime();
    try {
      const row = { id: 'm', payload: { sealed: 'message' } };
      builder.maybeSingle
        .mockResolvedValueOnce({ data: null, error: { message: 'unavailable' } })
        .mockResolvedValueOnce({ data: row, error: null });
      update({ id: 'm', pinned_at: 'now' });
      await vi.advanceTimersByTimeAsync(2000);
      expect(status).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledWith(row);
    } finally {
      sub.unsubscribe();
      vi.useRealTimers();
    }
  });
  it('ignores a pending refetch result when a newer row arrives', async () => {
    const { update, builder, next, sub } = realtime();
    let resolve!: (result: { data: unknown; error: null }) => void;
    const request = new Promise<{ data: unknown; error: null }>((done) => {
      resolve = done;
    });
    builder.maybeSingle.mockReturnValue(request);
    update({ id: 'm', pinned_at: 'now', payload: null });
    const deleted = { id: 'm', deleted_at: 'later', payload: {} };
    update(deleted);
    resolve({
      data: { id: 'm', pinned_at: 'now', payload: { sealed: 'ciphertext' } },
      error: null,
    });
    await request;
    expect(next.mock.calls).toEqual([[deleted]]);
    sub.unsubscribe();
  });
});

it('uses separate media and pagination filters on the same query', async () => {
  const requests: URL[] = [];
  const client = createClient('https://example.supabase.co', 'placeholder', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (url) => {
        requests.push(new URL(String(url)));
        return Response.json([]);
      },
    },
  });
  const injector = Injector.create({ providers: [{ provide: SUPABASE, useValue: client }] });
  const chat = runInInjectionContext(injector, () => new ChatData());
  const before = { created_at: '2026-01-01T00:00:00.000Z', id: 'm' };
  await chat.channelMediaMessages('room', 30, before);
  const query = requests[0].searchParams;
  expect(query.getAll('or')).toEqual([
    '(photos.neq.[],payload->paths->>0.not.is.null)',
    `(created_at.lt.${before.created_at},and(created_at.eq.${before.created_at},id.lt.${before.id}))`,
  ]);
  expect(query.get('order')).toBe('created_at.desc,id.desc');
});

it('checks message lifetimes in bounded batches under one account', async () => {
  const requests: { query: URLSearchParams; authorization: string | null }[] = [];
  const client = createClient('https://example.supabase.co', 'placeholder', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (url, init) => {
        requests.push({
          query: new URL(String(url)).searchParams,
          authorization: new Headers(init?.headers).get('Authorization'),
        });
        return Response.json([{ id: String(requests.length) }]);
      },
    },
  });
  vi.spyOn(client.auth, 'getSession').mockResolvedValue({
    data: { session: { user: { id: 'alice' }, access_token: 'alice-test-token' } as Session },
    error: null,
  });
  const injector = Injector.create({ providers: [{ provide: SUPABASE, useValue: client }] });
  const chat = runInInjectionContext(injector, () => new ChatData());
  const ids = Array.from({ length: 41 }, (_, i) => 'm' + i);
  expect(await chat.messageLifetimes('room', 'alice', ids)).toEqual([{ id: '1' }, { id: '2' }]);
  expect(requests.map(({ query }) => query.get('id'))).toEqual([
    `in.(${ids.slice(0, 40).join(',')})`,
    'in.(m40)',
  ]);
  for (const { query, authorization } of requests) {
    expect(query.get('select')).toBe('id,created_at,deleted_at,expires_at');
    expect(query.get('channel_id')).toBe('eq.room');
    expect(authorization).toBe('Bearer alice-test-token');
  }
});
