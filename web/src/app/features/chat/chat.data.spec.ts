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
    await expect(chat.edit('alice', 'id', 'edited')).rejects.toBeInstanceOf(ChatSessionChanged);
    expect(requests).toHaveLength(0);
  });

  it('keeps keys, envelopes and another account’s drafts out of scheduling', async () => {
    const { chat, requests } = setup();
    const time = new Date(Date.now() + 60000);
    await expect(chat.schedule('alice', 'room', 'draft', time, [])).rejects.toBeInstanceOf(
      ChatSessionChanged,
    );
    await expect(
      chat.schedule('bob', 'room', 'ggkey1.' + 'a'.repeat(43), time, []),
    ).rejects.toThrow('Cannot schedule');
    await expect(
      chat.schedule(
        'bob',
        'room',
        'ggenc1.a..' + 'b'.repeat(16) + '.a.' + 'c'.repeat(22),
        time,
        [],
      ),
    ).rejects.toThrow('Cannot schedule');
    expect(requests).toHaveLength(0);
    await chat.schedule('bob', 'room', 'later', time, []);
    expect(requests[0].get('Authorization')).toBe('Bearer bob-test-token');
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
