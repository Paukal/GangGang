// @vitest-environment node
import { afterEach, beforeEach, vi } from 'vitest';
import type { AppSupabaseClient } from '../../core/supabase';
import { chatNow, syncChatClock } from './chat-clock';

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
