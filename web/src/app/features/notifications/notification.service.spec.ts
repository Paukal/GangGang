import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { Router } from '@angular/router';
import { SwPush } from '@angular/service-worker';
import { BehaviorSubject, EMPTY, NEVER } from 'rxjs';
import { afterEach, vi } from 'vitest';
import { AuthService } from '../../core/auth.service';
import { ClubService } from '../../core/club.service';
import { environment } from '../../../environments/environment';
import { NotificationService } from './notification.service';
import { NotificationsData } from './notifications.data';

const originalKey = environment.vapidPublicKey;

async function setup() {
  vi.stubGlobal('Notification', { permission: 'granted' });
  const user = signal({ id: 'alice' });
  const choices = new Map<string, boolean>();
  Object.assign(environment, { vapidPublicKey: 'test' });
  const store = {
    get: (key: string[]) => ({ result: choices.get(JSON.stringify(key)) }),
    put: (value: boolean, key: string[]) => choices.set(JSON.stringify(key), value),
    delete: (key: string[]) => choices.delete(JSON.stringify(key)),
  };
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
  const sub = { options: { applicationServerKey: null }, endpoint: 'device', toJSON: () => ({}) };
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
  const data = { saveSubscription: vi.fn(), deleteSubscription: vi.fn().mockResolvedValue(null) };
  TestBed.configureTestingModule({
    providers: [
      { provide: AuthService, useValue: { user } },
      { provide: ClubService, useValue: { hasAccess: () => false } },
      { provide: SwPush, useValue: sw },
      { provide: NotificationsData, useValue: data },
      { provide: Router, useValue: {} },
      { provide: MatDialog, useValue: {} },
    ],
  });
  const service = TestBed.inject(NotificationService);
  TestBed.tick();
  await vi.waitFor(() => expect(service.previews()).toBe(true));
  return { service, sw, data, user, choices };
}
afterEach(() => {
  Object.assign(environment, { vapidPublicKey: originalKey });
  vi.unstubAllGlobals();
  vi.clearAllMocks();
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

it('finishes sign-out if worker registration never provides a subscription', async () => {
  const { service, sw, data } = await setup();
  Object.assign(sw, { subscription: NEVER });
  vi.useFakeTimers();
  try {
    const done = service.forgetDevice();
    await vi.advanceTimersByTimeAsync(2001);
    await expect(done).resolves.toBeUndefined();
    expect(data.deleteSubscription).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
