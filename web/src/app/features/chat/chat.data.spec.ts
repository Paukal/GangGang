// @vitest-environment node
import { Injector, runInInjectionContext } from '@angular/core';
import { createClient, type Session } from '@supabase/supabase-js';
import { vi } from 'vitest';
import { SUPABASE } from '../../core/supabase';
import { ChatData, ChatSessionChanged } from './chat.data';

// Use the installed SDK including its asynchronous auth lookup, with a local fetch stand-in.
function setup() {
  const requests: Headers[] = [];
  const client = createClient('https://example.supabase.co', 'placeholder', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (_url, init) => {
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
  return { chat, requests, session, getSession };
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
    await expect(chat.edit('alice', 'id', 'edited')).rejects.toBeInstanceOf(ChatSessionChanged);
    expect(requests).toHaveLength(0);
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

  it('keeps pasted chat keys out of search, edits and ordinary messages', async () => {
    const { chat, requests } = setup();
    const key = 'here is my ggkey1.test';
    await expect(chat.search('club', key)).resolves.toEqual([]);
    await expect(chat.send('bob', 'room', key, 'id')).rejects.toThrow('Share keys outside');
    await expect(chat.edit('bob', 'id', key)).rejects.toThrow('Share keys outside');
    expect(requests).toHaveLength(0);
  });
});
