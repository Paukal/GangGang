// @vitest-environment node
import { afterEach, beforeEach, vi } from 'vitest';
import type { AppSupabaseClient } from '../../core/supabase';
import { chatNow, syncChatClock } from './chat-clock';
import { ChatKeyStore } from './sealed-chat.service';

function server(time: number, delay = 0) {
  return {
    rpc: (name: string) => {
      expect(name).toBe('chat_server_time');
      return {
        abortSignal: () => {
          vi.advanceTimersByTime(delay);
          return { data: new Date(time).toISOString(), error: null };
        },
      };
    },
  } as unknown as AppSupabaseClient;
}

describe('chat clock', () => {
  beforeEach(async () => {
    vi.useFakeTimers().setSystemTime(new Date('2026-12-22T12:00:00Z'));
    await syncChatClock(server(Date.now()));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([-60000, 60000])(
    'accounts for %i ms of phone skew without granting a retry extension',
    async (skew) => {
      const db = Date.parse('2026-12-22T12:00:00Z');
      vi.setSystemTime(db + skew);
      await syncChatClock(server(db, 120));
      const deadline = chatNow() + 60000;
      expect(deadline).toBe(db + 60000);
      vi.setSystemTime(db);
      expect(chatNow()).toBe(db);
      vi.advanceTimersByTime(60000);
      expect(chatNow()).toBe(deadline);
    },
  );

  it('retires old keys against message timestamps even when the device is two minutes slow', async () => {
    const db = Date.now();
    vi.setSystemTime(db - 120000);
    await syncChatClock(server(db));
    const store = new ChatKeyStore();
    // Drive the IndexedDB callbacks without a browser. Use the actual version update.
    const read = { result: [{ value: 'old key', print: 'first' }], onsuccess: () => {} };
    const put = vi.fn();
    const tx = { objectStore: () => ({ get: () => read, put }), oncomplete: () => {} };
    store['db'] = Promise.resolve({ transaction: () => tx } as unknown as IDBDatabase);
    const saved = store.remember(['peer', 'alice', 'bob'], 'new key', 'next');
    await Promise.resolve();
    read.onsuccess();
    tx.oncomplete();
    await saved;
    expect(put.mock.calls[0][0][1].retired).toBe(db);
  });

  it('expires timers after an offline sleep that pauses the monotonic clock', async () => {
    const deadline = chatNow() + 60000;
    vi.setSystemTime(Date.now() + 600000);
    await syncChatClock({} as AppSupabaseClient);
    expect(chatNow()).toBeGreaterThan(deadline);
  });

  it('ignores a slow response, extreme skew and a missing clock RPC', async () => {
    await syncChatClock(server(Date.now() + 60000, 4000));
    expect(chatNow()).toBe(Date.now());
    await syncChatClock(server(Date.now() + 3600000));
    await syncChatClock({} as AppSupabaseClient);
    expect(chatNow()).toBe(Date.now());
  });
});
