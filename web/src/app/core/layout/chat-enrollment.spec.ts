import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, vi } from 'vitest';
import { watchChatEnrollment } from './chat-enrollment';

function setup() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  const member = signal<string | null>('alice');
  const ensure = vi.fn<(user: string) => Promise<void>>().mockResolvedValue(undefined);
  const watcher = TestBed.runInInjectionContext(() => watchChatEnrollment(member, ensure));
  return { ensure, member, watcher, visibility, online };
}

afterEach(() => {
  TestBed.resetTestingModule();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('recovers on Home from a transient failure without a reconnect, then stops checking', async () => {
  const { ensure } = setup();
  ensure.mockRejectedValueOnce(new Error('503'));
  TestBed.tick();
  await vi.advanceTimersByTimeAsync(4999);
  expect(ensure.mock.calls).toEqual([['alice']]);
  await vi.advanceTimersByTimeAsync(1);
  expect(ensure.mock.calls).toEqual([['alice'], ['alice']]);
  window.dispatchEvent(new Event('online'));
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(120000);
  expect(ensure).toHaveBeenCalledTimes(2);
});

it('backs off to one minute and waits for visible, online access', async () => {
  const { ensure, visibility, online } = setup();
  ensure.mockRejectedValue(new Error('Timeout'));
  TestBed.tick();
  for (const delay of [5000, 10000, 20000, 40000, 60000, 60000]) {
    const attempts = ensure.mock.calls.length;
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(ensure).toHaveBeenCalledTimes(attempts);
    await vi.advanceTimersByTimeAsync(1);
    expect(ensure).toHaveBeenCalledTimes(attempts + 1);
  }
  visibility.mockReturnValue('hidden');
  await vi.advanceTimersByTimeAsync(120000);
  expect(ensure).toHaveBeenCalledTimes(7);
  visibility.mockReturnValue('visible');
  online.mockReturnValue(false);
  document.dispatchEvent(new Event('visibilitychange'));
  expect(ensure).toHaveBeenCalledTimes(7);
  online.mockReturnValue(true);
  window.dispatchEvent(new Event('online'));
  window.dispatchEvent(new Event('online'));
  expect(ensure).toHaveBeenCalledTimes(8);
});

it('ignores a late failure after changing accounts', async () => {
  const { ensure, member } = setup();
  let fail!: (e: Error) => void;
  ensure.mockReturnValueOnce(new Promise<void>((_, reject) => (fail = reject)));
  TestBed.tick();
  member.set('bob');
  TestBed.tick();
  fail(new Error('503'));
  await vi.advanceTimersByTimeAsync(120000);
  window.dispatchEvent(new Event('online'));
  expect(ensure.mock.calls).toEqual([['alice'], ['bob']]);
});

it.each(['sign-out', 'shell teardown'])('cancels a pending retry on %s', async (action) => {
  const { ensure, watcher, member } = setup();
  ensure.mockRejectedValue(new Error('Timeout'));
  TestBed.tick();
  await vi.advanceTimersByTimeAsync(100);
  if (action === 'sign-out') {
    member.set(null);
    TestBed.tick();
  } else {
    watcher.destroy();
  }
  window.dispatchEvent(new Event('online'));
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(120000);
  expect(ensure.mock.calls).toEqual([['alice']]);
});
