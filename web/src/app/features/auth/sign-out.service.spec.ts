import { Injector, type DestroyableInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { of } from 'rxjs';
import { AuthService } from '../../core/auth.service';
import { NotifyService } from '../../core/notify.service';
import { CallService } from '../calls/call.service';
import { ChatKeysDialog } from '../chat/chat-keys.dialog';
import { SealedChatService } from '../chat/sealed-chat.service';
import { NotificationService } from '../notifications/notification.service';
import { SignOutDialog, SignOutService } from './sign-out.service';

const unsaved = {
  generation: 1,
  hasKeys: true,
  recoveryPending: true,
  setupPending: false,
  earlierKeys: false,
};
const saved = { ...unsaved, recoveryPending: false };
let fixture: DestroyableInjector | undefined;

afterEach(() => {
  fixture?.destroy();
  fixture = undefined;
  vi.restoreAllMocks();
});

function setup() {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  const user = vi.fn<() => { id: string } | null>().mockReturnValue({ id: 'alice' });
  const signOut = vi.fn(async (_scope: string) => {
    user.mockReturnValue(null);
  });
  const open = vi.fn().mockReturnValue({ afterClosed: () => of(true) });
  const state = vi.fn().mockResolvedValue(unsaved);
  const forget = vi.fn().mockResolvedValue(true);
  const stopForSignOut = vi.fn();
  const dropPush = vi.fn().mockResolvedValue(true);
  const warn = vi.fn();
  fixture = Injector.create({
    providers: [
      SignOutService,
      { provide: CallService, useValue: { stopForSignOut } },
      {
        provide: AuthService,
        useValue: { user, generation: () => (user() ? 1 : 2), ready: Promise.resolve(), signOut },
      },
      { provide: MatDialog, useValue: { open } },
      { provide: SealedChatService, useValue: { localKeyState: state, forget } },
      { provide: NotificationService, useValue: { forgetDevice: dropPush } },
      { provide: NotifyService, useValue: { error: warn } },
    ],
  });
  return {
    service: fixture.get(SignOutService),
    signOut,
    open,
    state,
    forget,
    dropPush,
    warn,
    user,
    stopForSignOut,
  };
}

it('preserves unsaved keys and the session when the user cancels', async () => {
  const { service, open, forget, signOut, stopForSignOut } = setup();
  open.mockReturnValueOnce({ afterClosed: () => of(false) });
  expect(await service.signOut()).toBe(false);
  expect(open).toHaveBeenCalledWith(SignOutDialog, expect.objectContaining({ data: unsaved }));
  expect(forget).not.toHaveBeenCalled();
  expect(stopForSignOut).not.toHaveBeenCalled();
  expect(signOut).not.toHaveBeenCalled();
});

it('opens recovery first and clears keys only after the user confirms sign-out', async () => {
  const { service, open, state, forget, signOut, dropPush, stopForSignOut } = setup();
  open.mockReturnValueOnce({ afterClosed: () => of('save-code') });
  state.mockResolvedValueOnce(unsaved).mockResolvedValueOnce(saved);
  expect(await service.signOut()).toBe(true);
  expect(open).toHaveBeenNthCalledWith(2, ChatKeysDialog, expect.anything());
  expect(open).toHaveBeenNthCalledWith(3, SignOutDialog, expect.objectContaining({ data: saved }));
  expect(stopForSignOut).toHaveBeenCalledOnce();
  expect(stopForSignOut).toHaveBeenCalledBefore(forget);
  expect(forget).toHaveBeenCalledWith('alice', saved);
  expect(forget.mock.invocationCallOrder[0]).toBeLessThan(signOut.mock.invocationCallOrder[0]);
  expect(dropPush.mock.invocationCallOrder[0]).toBeLessThan(signOut.mock.invocationCallOrder[0]);
});

it('asks again if another tab changes keys before the atomic removal', async () => {
  const { service, open, state, forget, signOut } = setup();
  const changed = { ...unsaved, earlierKeys: true, generation: 2 };
  state.mockResolvedValueOnce(unsaved).mockResolvedValueOnce(changed);
  forget.mockResolvedValueOnce(false);
  expect(await service.signOut()).toBe(true);
  expect(open).toHaveBeenNthCalledWith(
    2,
    SignOutDialog,
    expect.objectContaining({ data: changed }),
  );
  expect(forget).toHaveBeenNthCalledWith(2, 'alice', changed);
  expect(signOut).toHaveBeenCalledOnce();
});

it('allows deliberate local-only sign-out when offline', async () => {
  const { service, signOut, forget } = setup();
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  expect(await service.signOut()).toBe(true);
  expect(forget).toHaveBeenCalledWith('alice', unsaved);
  expect(signOut).toHaveBeenCalledWith('local');
});

it('keeps the session if cleanup fails and emergency sign-out is declined', async () => {
  const { service, open, forget, signOut } = setup();
  forget.mockRejectedValueOnce(new Error('Storage unavailable'));
  open
    .mockReturnValueOnce({ afterClosed: () => of(true) })
    .mockReturnValueOnce({ afterClosed: () => of(false) });
  expect(await service.signOut()).toBe(false);
  expect(open).toHaveBeenCalledTimes(2);
  expect(signOut).not.toHaveBeenCalled();
});

it('warns without trapping a signed-in user if the browser cannot disable notifications', async () => {
  const { service, dropPush, warn, signOut } = setup();
  dropPush.mockResolvedValue(false);
  expect(await service.signOut()).toBe(true);
  expect(warn).toHaveBeenCalledWith(
    null,
    expect.stringContaining('Notifications may still arrive'),
  );
  expect(signOut).toHaveBeenCalledOnce();
});

it('warns about unsent legacy messages even without a key and allows review before sign-out', async () => {
  const { service, state, open, signOut, forget } = setup();
  state.mockResolvedValue({ ...saved, hasKeys: false });
  localStorage.setItem(
    'gg-outbox:alice',
    JSON.stringify([
      {
        sender_id: 'alice',
        client_id: 'one',
        channel_id: 'room',
        created_at: new Date().toISOString(),
        body: 'pending',
      },
    ]),
  );
  try {
    open.mockReturnValueOnce({ afterClosed: () => of(false) });
    expect(await service.signOut()).toBe(false);
    expect(open).toHaveBeenCalledOnce();
    expect(signOut).not.toHaveBeenCalled();
    expect(forget).not.toHaveBeenCalled();
    expect(localStorage.getItem('gg-outbox:alice')).toContain('pending');
  } finally {
    localStorage.removeItem('gg-outbox:alice');
  }
});

it.each(['setupPending', 'recoveryPending'] as const)(
  'prioritizes backing up while %s and keeps deliberate sign-out available',
  (reason) => {
    const close = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        { provide: MAT_DIALOG_DATA, useValue: { ...saved, [reason]: true } },
        { provide: MatDialogRef, useValue: { close } },
      ],
    });
    const signOutDialog = TestBed.createComponent(SignOutDialog);
    signOutDialog.detectChanges();
    const panel = signOutDialog.nativeElement as HTMLElement;
    expect(panel.textContent).toContain('permanently lock you out');
    expect(panel.textContent).toContain('Messages without a backup may become unreadable.');
    const primary = panel.querySelector<HTMLButtonElement>('button[mat-flat-button]');
    expect(primary?.textContent.trim()).toBe('Back up chats');
    primary?.click();
    expect(close).toHaveBeenCalledWith('save-code');
    const proceed = [...panel.querySelectorAll('button')].find(
      (button) => button.textContent.trim() === 'Sign out without saving',
    );
    proceed?.click();
    expect(close).toHaveBeenCalledWith(true);
  },
);
