import { linkedSignal, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { Router } from '@angular/router';
import { SwPush } from '@angular/service-worker';
import { BehaviorSubject, EMPTY, NEVER } from 'rxjs';
import { afterEach, vi } from 'vitest';
import { retiredPushEndpoints } from '../../core/preview-settings';
import { AuthService } from '../../core/auth.service';
import { ClubService } from '../../core/club.service';
import { environment } from '../../../environments/environment';
import { NotificationService } from './notification.service';
import { LatePushDialog } from './late-push.dialog';
import { NotificationsData, type PushDelayStatus } from './notifications.data';

const originalKey = environment.vapidPublicKey;

async function setup() {
  vi.stubGlobal('Notification', { permission: 'granted' });
  const user = signal({ id: 'alice' });
  const generation = linkedSignal<string, number>({
    source: () => user().id,
    computation: (_, prior) => (prior?.value ?? 0) + 1,
  });
  const choices = new Map<string, boolean>();
  const stopPushForCurrentSession = vi.fn().mockResolvedValue(true);
  const ensurePushSession = vi.fn().mockResolvedValue(true);
  Object.assign(environment, { vapidPublicKey: 'test' });
  const store = {
    get: (key: string[]) => ({ result: choices.get(JSON.stringify(key)) }),
    getAllKeys: () => ({
      result: [...choices.keys()]
        .map((key) => JSON.parse(key))
        .filter((key) => key[0] === 'push-retired'),
    }),
    put: (value: boolean, key: string[]) => choices.set(JSON.stringify(key), value),
    delete: (key: string[]) => choices.delete(JSON.stringify(key)),
  };
  vi.stubGlobal('IDBKeyRange', { bound: () => null });
  vi.stubGlobal('indexedDB', {
    open: () => {
      const result = {
        close: () => {},
        transaction: () => {
          const tx = { objectStore: () => store, oncomplete: () => {} };
          queueMicrotask(() => tx.oncomplete());
          return tx;
        },
      };
      const req = { result, onsuccess: () => {} };
      queueMicrotask(() => req.onsuccess());
      return req;
    },
  });
  const sub = {
    options: { applicationServerKey: null },
    endpoint: 'device',
    toJSON: () => ({}),
    unsubscribe: vi.fn(async () => {
      subscription.next(null);
      return true;
    }),
  };
  const subscription = new BehaviorSubject<typeof sub | null>(sub);
  const sw = {
    isEnabled: true,
    subscription,
    notificationClicks: EMPTY,
    requestSubscription: vi.fn(async () => {
      subscription.next(sub);
      return sub;
    }),
    unsubscribe: vi.fn(async () => subscription.next(null)),
  };
  const data = {
    saveSubscription: vi.fn(),
    deleteSubscription: vi.fn().mockResolvedValue(null),
    pushDelayStatus: vi.fn<() => Promise<PushDelayStatus>>(),
  };
  const hasAccess = vi.fn(() => false);
  const openDialog = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      {
        provide: AuthService,
        useValue: {
          user,
          generation,
          stopPushForCurrentSession,
          ensurePushSession,
          session: () => ({ user: user(), access_token: 'fixture' }),
        },
      },
      { provide: ClubService, useValue: { hasAccess } },
      { provide: SwPush, useValue: sw },
      { provide: NotificationsData, useValue: data },
      { provide: Router, useValue: {} },
      { provide: MatDialog, useValue: { open: openDialog } },
    ],
  });
  const service = TestBed.inject(NotificationService);
  TestBed.tick();
  await vi.waitFor(() => expect(service.previews()).toBe(true));
  return {
    service,
    sw,
    data,
    user,
    choices,
    stopPushForCurrentSession,
    sub,
    ensurePushSession,
    hasAccess,
    openDialog,
  };
}
afterEach(() => {
  Object.assign(environment, { vapidPublicKey: originalKey });
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('honours the previous device opt-out during repair and prompts until explicit enable', async () => {
  const { service, sw, data, choices, hasAccess, openDialog } = await setup();
  localStorage.setItem('gg-push-off', '1');
  try {
    hasAccess.mockReturnValue(true);
    await service.promptOnOpen();
    expect(service.pushState()).toBe('off');
    expect(sw.requestSubscription).not.toHaveBeenCalled();
    expect(data.saveSubscription).not.toHaveBeenCalled();
    expect(openDialog).not.toHaveBeenCalled();
    expect(choices.get(JSON.stringify(['push-paused', 'alice']))).toBe(true);
    await service.enablePush();
    expect(localStorage.getItem('gg-push-off')).toBeNull();
    expect(service.pushState()).toBe('on');
  } finally {
    localStorage.removeItem('gg-push-off');
  }
});

it('keeps push off during automatic repair and restores the default on explicit re-enable', async () => {
  const { service, sw, data, choices } = await setup();
  await service.disablePush();
  await service.syncDevice();
  expect(service.pushState()).toBe('off');
  expect(sw.requestSubscription).not.toHaveBeenCalled();
  expect(data.saveSubscription).not.toHaveBeenCalled();
  await service.enablePush();
  expect(service.pushState()).toBe('on');
  expect(choices.size).toBe(0);
  expect(service.previews()).toBe(true);
});

it('keeps an explicit preview opt-out across push changes and isolates it by account', async () => {
  const { service, user } = await setup();
  await service.setPreviews(false);
  await service.disablePush();
  await service.enablePush();
  expect(service.previews()).toBe(false);
  user.set({ id: 'bob' });
  TestBed.tick();
  await vi.waitFor(() => expect(service.previews()).toBe(true));
  user.set({ id: 'alice' });
  TestBed.tick();
  await vi.waitFor(() => expect(service.previews()).toBe(false));
});

it('still unsubscribes and warns when the browser cannot remember the pause', async () => {
  const { service, sw } = await setup();
  vi.stubGlobal('indexedDB', undefined);
  await expect(service.disablePush()).rejects.toThrow('notifications may resume');
  expect(sw.unsubscribe).toHaveBeenCalledOnce();
  expect(service.pushState()).toBe('off');
});

it('reports degraded push until a subscribed device can read browser storage again', async () => {
  const { service, ensurePushSession } = await setup();
  ensurePushSession.mockClear();
  const open = vi.spyOn(indexedDB, 'open').mockImplementation(() => {
    throw new Error('storage unavailable');
  });
  try {
    await service.refreshPushState();
    expect(service.pushState()).toBe('degraded');
    expect(ensurePushSession).not.toHaveBeenCalled();
  } finally {
    open.mockRestore();
  }
  await service.refreshPushState();
  expect(service.pushState()).toBe('on');
});

it('does not report push on when the browser subscription has no matching session mirror', async () => {
  const { service, ensurePushSession } = await setup();
  ensurePushSession.mockResolvedValue(false);
  await service.refreshPushState();
  expect(service.pushState()).toBe('degraded');
  await expect(service.enablePush()).rejects.toThrow('Push needs attention');
  ensurePushSession.mockResolvedValue(true);
  await service.refreshPushState();
  expect(service.pushState()).toBe('on');
});

it('finishes sign-out if worker registration never provides a subscription', async () => {
  const { service, sw, data } = await setup();
  Object.assign(sw, { subscription: NEVER });
  vi.useFakeTimers();
  try {
    const done = service.forgetDevice();
    await vi.advanceTimersByTimeAsync(2001);
    await expect(done).resolves.toBe(true);
    expect(data.deleteSubscription).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it('ends automatic repair and pauses push when the worker never supplies a subscription', async () => {
  const { service, sw, data } = await setup();
  Object.assign(sw, { subscription: NEVER });
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    const repair = service.syncDevice();
    await vi.advanceTimersByTimeAsync(5001);
    await repair;
    expect(service.pushState()).toBe('degraded');
    const disable = expect(service.disablePush()).rejects.toThrow('Push is paused');
    await vi.advanceTimersByTimeAsync(5001);
    await disable;
    expect(service.pushState()).toBe('off');
    expect(data.deleteSubscription).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it('stops the worker before cleanup, unsubscribes with no network, and retries the retired endpoint', async () => {
  const { service, sw, data, sub, stopPushForCurrentSession } = await setup();
  data.deleteSubscription.mockRejectedValueOnce(new Error('offline'));
  await service.forgetDevice();
  expect(stopPushForCurrentSession).toHaveBeenCalledOnce();
  expect(sub.unsubscribe).toHaveBeenCalledOnce();
  expect(stopPushForCurrentSession.mock.invocationCallOrder[0]).toBeLessThan(
    sub.unsubscribe.mock.invocationCallOrder[0],
  );
  expect(await retiredPushEndpoints('alice')).toEqual(['device']);
  // A resumed browser can have a new push endpoint.
  sw.subscription.next({ ...sub, endpoint: 'replacement' });
  await service.syncDevice();
  expect(data.deleteSubscription).toHaveBeenCalledTimes(2);
  expect(await retiredPushEndpoints('alice')).toEqual([]);
});

it('reports when neither the worker setting nor browser unsubscription could be confirmed', async () => {
  const { service, sub, stopPushForCurrentSession } = await setup();
  stopPushForCurrentSession.mockResolvedValue(false);
  sub.unsubscribe.mockRejectedValueOnce(new Error('unavailable'));
  await expect(service.forgetDevice()).resolves.toBe(false);
});

it.each([false, true])(
  'opens the notification delay guide only if its account is current (%s)',
  async (switchAccount) => {
    const { service, user, data, hasAccess, openDialog } = await setup();
    vi.stubGlobal('navigator', { userAgent: 'Android' });
    hasAccess.mockReturnValue(true);
    let finish!: (status: PushDelayStatus) => void;
    data.pushDelayStatus.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    await service.promptOnOpen();
    await vi.waitFor(() => expect(data.pushDelayStatus).toHaveBeenCalledOnce());
    if (switchAccount) user.set({ id: 'bob' });
    finish({
      measured: 5,
      late: 3,
      last_late_at: new Date().toISOString(),
      typical_late_minutes: 4,
      last_good_test_at: null,
      test: null,
    });
    await Promise.resolve();
    if (switchAccount) expect(openDialog).not.toHaveBeenCalled();
    else
      expect(openDialog).toHaveBeenCalledWith(
        LatePushDialog,
        expect.objectContaining({ data: { lateMinutes: 4, auto: true } }),
      );
  },
);
