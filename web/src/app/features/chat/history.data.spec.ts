import { vi } from 'vitest';
import type { AppSupabaseClient } from '../../core/supabase';
import type { Message } from './chat.data';
import { ChatHistoryData, HistoryUnavailable } from './history.data';

it('coalesces reads of the same encrypted entry but never caches errors or missing history', async () => {
  const responses = vi
    .fn()
    .mockResolvedValueOnce({ error: new Error('Gateway'), status: 503 })
    .mockResolvedValueOnce({ data: null, status: 200 })
    .mockResolvedValue({ data: 'wrapped', status: 200 });
  const db = {
    rpc: () => ({ abortSignal: () => ({ setHeader: responses }) }),
  } as unknown as AppSupabaseClient;
  const data = new ChatHistoryData(db, async () => 'token');
  const row = { id: 'message' } as Message;
  const get = () => data.get('alice', row, 1, 'digest');
  await expect(get()).rejects.toThrow(HistoryUnavailable);
  await expect(get()).rejects.toThrow(HistoryUnavailable);
  await expect(Promise.all([get(), get()])).resolves.toEqual(['wrapped', 'wrapped']);
  expect(await get()).toBe('wrapped');
  expect(responses).toHaveBeenCalledTimes(3);
  await data.get('alice', row, 2, 'digest');
  await data.get('bob', row, 2, 'digest');
  await data.get('bob', row, 2, 'another');
  await data.get('bob', { ...row }, 2, 'another');
  expect(responses).toHaveBeenCalledTimes(7);
});
