import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { AuthService } from '../../core/auth.service';
import { SUPABASE } from '../../core/supabase';
import { NotificationsData } from './notifications.data';
import { LatePushDialog } from './late-push.dialog';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { NotifyService } from '../../core/notify.service';
import type { PushDelayStatus } from './notifications.data';

function fixture() {
  const generation = signal(0);
  const session = signal({ user: { id: 'alice' }, access_token: 'alice-token' });
  const getSubscription = vi.fn().mockResolvedValue({ endpoint: 'https://push.test/alice-phone' });
  const rpc = vi.fn().mockReturnValue({
    setHeader: vi.fn().mockResolvedValue({ data: { test: null }, error: null }),
  });
  vi.stubGlobal('navigator', {
    serviceWorker: {
      getRegistration: vi.fn().mockResolvedValue({ pushManager: { getSubscription } }),
    },
  });
  TestBed.configureTestingModule({
    providers: [
      { provide: AuthService, useValue: { generation, session, ready: Promise.resolve() } },
      { provide: SUPABASE, useValue: { rpc } },
    ],
  });
  return { api: TestBed.inject(NotificationsData), rpc, getSubscription, generation, session };
}

afterEach(() => vi.unstubAllGlobals());

it('sends and reads a diagnostic for this browser subscription with its captured bearer', async () => {
  const { api, rpc } = fixture();
  await api.sendLockTest();
  await api.pushDelayStatus();
  expect(rpc.mock.calls).toEqual([
    ['send_lock_test', { p_endpoint: 'https://push.test/alice-phone' }],
    ['push_delay_status', { p_endpoint: 'https://push.test/alice-phone' }],
  ]);
  expect(rpc.mock.results[0].value.setHeader).toHaveBeenCalledWith(
    'Authorization',
    'Bearer alice-token',
  );
});

it('does not send the old device request after an account switch during discovery', async () => {
  const { api, rpc, getSubscription, generation, session } = fixture();
  let finish!: (value: { endpoint: string }) => void;
  getSubscription.mockReturnValue(new Promise((resolve) => (finish = resolve)));
  const request = api.sendLockTest();
  await vi.waitFor(() => expect(getSubscription).toHaveBeenCalled());
  generation.set(1);
  session.set({ user: { id: 'bob' }, access_token: 'bob-token' });
  finish({ endpoint: 'https://push.test/alice-phone' });
  await expect(request).rejects.toThrow('account changed');
  expect(rpc).not.toHaveBeenCalled();
});

it('requires a current browser subscription to start a device test', async () => {
  const { api, rpc, getSubscription } = fixture();
  getSubscription.mockResolvedValue(null);
  await expect(api.sendLockTest()).rejects.toThrow('this device');
  expect(rpc).not.toHaveBeenCalled();
});

const previousStatus: PushDelayStatus = {
  measured: 0,
  late: 0,
  last_late_at: null,
  typical_late_minutes: null,
  last_good_test_at: new Date().toISOString(),
  test: {
    id: 'previous-test',
    created_at: new Date().toISOString(),
    due_at: null,
    sent_at: new Date().toISOString(),
    reached_at: new Date().toISOString(),
    status: 'sent',
  },
};

function dialogFixture(pushDelayStatus = vi.fn().mockResolvedValue(previousStatus)) {
  const sendLockTest = vi.fn().mockResolvedValue('new-test');
  TestBed.configureTestingModule({
    providers: [
      { provide: MAT_DIALOG_DATA, useValue: { auto: false, lateMinutes: null } },
      { provide: MatDialogRef, useValue: { close: vi.fn() } },
      { provide: NotificationsData, useValue: { pushDelayStatus, sendLockTest } },
      { provide: AuthService, useValue: { generation: () => 1 } },
      { provide: NotifyService, useValue: { error: vi.fn() } },
    ],
  });
  const fixture = TestBed.createComponent(LatePushDialog);
  return { dialog: fixture.componentInstance, pushDelayStatus, sendLockTest };
}

it('keeps a new test pending when its first status refresh fails instead of showing an old success', async () => {
  const { dialog, pushDelayStatus } = dialogFixture();
  await vi.waitFor(() => expect(dialog['testState']()).toBe('good'));
  pushDelayStatus.mockRejectedValueOnce(new Error('Offline'));

  await dialog['test']();

  expect(dialog['testState']()).toBe('waiting');
  expect(dialog['status']()?.test?.id).toBe('new-test');
  pushDelayStatus.mockResolvedValueOnce(previousStatus);
  await dialog['refresh']();
  expect(dialog['testState']()).toBe('waiting');
});

it('ignores a late opening read after starting a new test', async () => {
  let resolve!: (value: PushDelayStatus) => void;
  const read = vi.fn().mockReturnValueOnce(new Promise((done) => (resolve = done)));
  read.mockRejectedValueOnce(new Error('Offline'));
  const { dialog } = dialogFixture(read);

  await dialog['test']();
  resolve(previousStatus);
  await Promise.resolve();

  expect(dialog['testState']()).toBe('waiting');
  expect(dialog['status']()?.test?.id).toBe('new-test');
});

it('accepts a matching result even when a newer poll is still in flight', async () => {
  const { dialog, pushDelayStatus } = dialogFixture();
  await vi.waitFor(() => expect(dialog['testState']()).toBe('good'));
  pushDelayStatus.mockRejectedValueOnce(new Error('Offline'));
  await dialog['test']();
  let resolve!: (value: PushDelayStatus) => void;
  pushDelayStatus.mockReturnValueOnce(new Promise((done) => (resolve = done)));
  pushDelayStatus.mockReturnValueOnce(new Promise(() => {}));
  const earlier = dialog['refresh']();
  void dialog['refresh']();

  resolve({ ...previousStatus, test: { ...previousStatus.test!, id: 'new-test' } });
  await earlier;

  expect(dialog['testState']()).toBe('good');
});
