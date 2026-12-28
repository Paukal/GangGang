import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef, MatDialogState } from '@angular/material/dialog';
import { Subject, of } from 'rxjs';
import { vi } from 'vitest';
import { NotifyService } from '../../core/notify.service';
import { ChatKeysDialog, type ChatKeysData } from './chat-keys.dialog';
import { SealedChatService, type KeyStatus } from './sealed-chat.service';

async function setup(
  status: KeyStatus | null,
  localKeys = status?.unlocked ?? false,
  channel: string | null = 'room',
) {
  const active = signal(true);
  const save = vi.fn().mockResolvedValue(undefined);
  const notify = { success: vi.fn(), error: vi.fn() };
  const service = {
    revision: signal(0),
    history: { status: vi.fn().mockResolvedValue(null) },
    validateHistoryCode: vi.fn().mockResolvedValue(() => 'saved-code'),
    enableHistory: vi.fn(),
    restore: vi.fn(),
    restorePasskey: vi.fn(),
    progress: signal(null),
    inspectRecovery: vi.fn().mockResolvedValue(status),
    localRecoveryPrint: vi.fn().mockResolvedValue('current'),
    ensureChatKey: vi.fn().mockResolvedValue(undefined),
    recoveryRevision: signal(0),
    inspect: status
      ? vi.fn().mockResolvedValue(status)
      : vi.fn().mockRejectedValue(new Error('offline')),
    hasLocalKeys: vi.fn().mockResolvedValue(localKeys),
    forget: vi.fn().mockResolvedValue(undefined),
    prepare: vi.fn().mockResolvedValue({ code: 'example-code', save }),
    verify: vi.fn().mockResolvedValue(undefined),
    revealRecovery: vi.fn().mockResolvedValue('demo-recovery-code'),
    confirmRecovery: vi.fn().mockResolvedValue(undefined),
  };
  const closing = new Subject<void>();
  const ref = {
    getState: vi.fn<() => MatDialogState>().mockReturnValue(MatDialogState.OPEN),
    close: vi.fn(),
    disableClose: false,
    beforeClosed: () => closing,
  };
  const data: ChatKeysData = {
    user: 'alice',
    channel,
    nameOf: (user) => user,
    active,
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: MAT_DIALOG_DATA, useValue: data },
      { provide: MatDialogRef, useValue: ref },
      { provide: SealedChatService, useValue: service },
      { provide: NotifyService, useValue: notify },
    ],
  }).overrideComponent(ChatKeysDialog, {
    add: {
      providers: [
        { provide: MatDialog, useValue: { open: () => ({ afterClosed: () => of(true) }) } },
      ],
    },
  });
  const fixture = TestBed.createComponent(ChatKeysDialog);
  fixture.detectChanges();
  await vi.waitFor(() => expect(fixture.componentInstance['busy']()).toBe(false));
  fixture.detectChanges();
  return {
    dialog: fixture.componentInstance,
    notify,
    service,
    save,
    active,
    ref,
    fixture,
    closing,
  };
}

const unregistered: KeyStatus = {
  registered: false,
  unlocked: false,
  fingerprint: null,
  expected: null,
  peers: [],
};

const pendingRecovery: KeyStatus = {
  ...unregistered,
  registered: true,
  unlocked: true,
  expected: 'current',
  fingerprint: 'current',
  recoveryPending: true,
};

it('reveals the pending recovery code on request and requires acknowledgement before completion', async () => {
  const { dialog, service, fixture } = await setup(pendingRecovery);
  expect(fixture.nativeElement.textContent).toContain('Show recovery code');
  expect(fixture.nativeElement.textContent).not.toContain('demo-recovery-code');
  expect(service.revealRecovery).not.toHaveBeenCalled();
  await dialog['showRecovery']();
  fixture.detectChanges();
  expect(service.revealRecovery).toHaveBeenCalledExactlyOnceWith('alice', 'current');
  expect(fixture.nativeElement.textContent).toContain('demo-recovery-code');

  await dialog['prepareKey'](true);
  await dialog['forgetKey']();
  await dialog['finishRecovery']();
  expect(service.prepare).not.toHaveBeenCalled();
  expect(service.forget).not.toHaveBeenCalled();
  expect(service.confirmRecovery).not.toHaveBeenCalled();

  dialog['recoverySaved'].set(true);
  await dialog['finishRecovery']();
  fixture.detectChanges();
  expect(service.confirmRecovery).toHaveBeenCalledExactlyOnceWith('alice', 'current');
  expect(fixture.nativeElement.textContent).not.toContain('demo-recovery-code');
  expect(fixture.nativeElement.textContent).not.toContain('Show recovery code');
});

it.each(['revision', 'recoveryRevision'] as const)(
  'drops a late disclosure after %s changes',
  async (change) => {
    const { dialog, service, fixture } = await setup(pendingRecovery);
    let release!: (code: string) => void;
    service.revealRecovery.mockReturnValueOnce(
      new Promise<string>((resolve) => (release = resolve)),
    );
    const pending = dialog['showRecovery']();
    service[change].set(1);
    release('late-code');
    await pending;
    fixture.detectChanges();
    expect(dialog['revealedCode']()).toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain('late-code');
  },
);

it('clears a revealed code on refresh, session change, and dismissal', async () => {
  const { dialog, fixture, active, closing } = await setup(pendingRecovery);
  await dialog['showRecovery']();
  await dialog['refresh']();
  expect(dialog['revealedCode']()).toBeNull();
  await dialog['showRecovery']();
  active.set(false);
  fixture.detectChanges();
  expect(dialog['revealedCode']()).toBeNull();
  active.set(true);
  await dialog['showRecovery']();
  expect(dialog['revealedCode']()).toBe('demo-recovery-code');
  closing.next();
  expect(dialog['revealedCode']()).toBeNull();
});

it('removes the recovery prompt when another tab confirms that the code was saved', async () => {
  const { dialog, service, fixture } = await setup(pendingRecovery);
  await dialog['showRecovery']();
  service.inspect.mockResolvedValue({ ...pendingRecovery, recoveryPending: false });
  service.recoveryRevision.update((value) => value + 1);
  expect(dialog['revealedCode']()).toBeNull();
  fixture.detectChanges();
  await vi.waitFor(() => expect(dialog['status']()?.recoveryPending).toBe(false));
  fixture.detectChanges();
  expect(fixture.nativeElement.textContent).not.toContain('Show recovery code');
});

it('keeps recovery and verification independent of channel encryption policy', async () => {
  const { fixture } = await setup(pendingRecovery);
  expect(fixture.nativeElement.textContent).toContain('Show recovery code');
  expect(fixture.nativeElement.textContent).not.toContain('Allow unencrypted messages');
  expect(fixture.nativeElement.textContent).not.toContain('Require encrypted messages');
});

it('requires acknowledgement of a saved recovery code before registering', async () => {
  const { dialog, service, save } = await setup(unregistered);
  await dialog['prepareKey'](false);
  expect(service.prepare).toHaveBeenCalledWith('alice', null);
  expect(dialog['prepared']()?.code).toBe('example-code');
  await dialog['saveKey']();
  expect(save).not.toHaveBeenCalled();

  dialog['savedCode'].set(true);
  await dialog['saveKey']();
  expect(save).toHaveBeenCalledOnce();
  expect(dialog['prepared']()).toBeNull();
});

it('closes on a stale session without registering a prepared key', async () => {
  const { dialog, save, active, ref } = await setup(unregistered);
  await dialog['prepareKey'](false);
  dialog['savedCode'].set(true);
  active.set(false);
  await dialog['saveKey']();

  expect(save).not.toHaveBeenCalled();
  expect(dialog['prepared']()).toBeNull();
  expect(ref.close).toHaveBeenCalled();
});

it('requires a current comparison before verifying a peer in this chat', async () => {
  const peer = { user: 'bob', fingerprint: 'fingerprint-bob', verified: false, changed: true };
  const { dialog, service } = await setup({
    registered: true,
    unlocked: true,
    fingerprint: 'fingerprint-alice',
    expected: 'fingerprint-alice',
    peers: [peer],
  });
  await dialog['verifyPeer']();
  expect(service.verify).not.toHaveBeenCalled();

  dialog['checking'].set(peer);
  await dialog['refresh']();
  await dialog['verifyPeer']();
  expect(service.verify).not.toHaveBeenCalled();

  dialog['checking'].set(peer);
  await dialog['verifyPeer']();
  expect(service.verify).toHaveBeenCalledExactlyOnceWith('alice', 'bob', 'fingerprint-bob', 'room');
});

it.each([{ ...unregistered, registered: true, expected: 'replacement fingerprint' }, null])(
  'can erase local keys when they differ from the server or chat is offline',
  async (status) => {
    const { fixture, dialog, service } = await setup(status, true);
    const forget = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find(
      (button) => button.textContent.trim() === 'Forget keys on this device',
    );
    expect(forget?.disabled).toBe(false);
    service.hasLocalKeys.mockResolvedValue(false);
    await dialog['forgetKey']();
    expect(service.forget).toHaveBeenCalledWith('alice');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('Forget keys on this device');
  },
);

it('requires a current local identity before offering replacement', async () => {
  const { dialog, fixture, service } = await setup({
    ...unregistered,
    registered: true,
    expected: 'current',
  });
  expect(fixture.nativeElement.textContent).toContain('Signing in alone can’t restore your chats');
  expect(fixture.nativeElement.textContent).not.toContain('Replace chat key');
  await dialog['prepareKey'](true);
  expect(service.prepare).not.toHaveBeenCalled();
});

it('saves recovery from the app reminder without exposing chat controls or needing a roster', async () => {
  const { dialog, service, fixture, ref } = await setup(pendingRecovery, true, null);
  expect(service.inspect).not.toHaveBeenCalled();
  expect(fixture.nativeElement.textContent).not.toContain('Replace chat key');
  expect(fixture.nativeElement.textContent).not.toContain('Forget keys');
  await dialog['showRecovery']();
  dialog['recoverySaved'].set(true);
  await dialog['finishRecovery']();
  expect(service.confirmRecovery).toHaveBeenCalledWith('alice', 'current');
  expect(ref.close).toHaveBeenCalled();
});

it('offers a retry instead of asking for a code before first registration is confirmed', async () => {
  const { dialog, service, fixture } = await setup(
    { ...unregistered, registered: true, setupPending: true },
    true,
  );
  expect(fixture.nativeElement.textContent).toContain('Finish setting up chat');
  expect(fixture.nativeElement.textContent).not.toContain('Restore chat key');
  service.inspect.mockResolvedValue(pendingRecovery);
  await dialog['refresh']();
  expect(service.ensureChatKey).toHaveBeenCalledWith('alice');
  expect(dialog['status']()?.recoveryPending).toBe(true);
});

it('requires valid saved-code confirmation before showing passkey creation and invalidates it on edits', async () => {
  const { dialog, fixture, service } = await setup({ ...pendingRecovery, recoveryPending: false });
  Object.defineProperty(dialog, 'supported', { value: true });
  const code = dialog['recoveryCode'];
  code.setValue('wrong');
  service.validateHistoryCode.mockRejectedValueOnce(new Error('Invalid code'));
  await dialog['validateCode']();
  await dialog['passkey']();
  expect(service.enableHistory).not.toHaveBeenCalled();
  code.setValue('saved-code');
  await dialog['validateCode']();
  fixture.detectChanges();
  expect(fixture.nativeElement.textContent).toContain('Back up with a passkey');
  code.setValue('changed');
  fixture.detectChanges();
  expect(fixture.nativeElement.textContent).not.toContain('Back up with a passkey');
  await dialog['passkey']();
  expect(service.enableHistory).not.toHaveBeenCalled();
});

it('keeps fingerprints and key management collapsed after a successful passkey backup', async () => {
  const { fixture, service, dialog } = await setup({
    ...pendingRecovery,
    recoveryPending: false,
    archiveUnlocked: true,
    peers: [{ user: 'bob', fingerprint: 'bob-print', verified: false, changed: false }],
  });
  service.history.status.mockResolvedValue({ credential: 'example' });
  await dialog['refresh']();
  fixture.detectChanges();
  const panel = fixture.nativeElement as HTMLElement;
  expect(panel.textContent).toContain('Passkey backup is on');
  expect(panel.querySelector('code')?.closest('details')?.open).toBe(false);
  const replace = [...panel.querySelectorAll('button')].find(
    (button) => button.textContent.trim() === 'Replace chat key',
  );
  expect(replace?.closest('details')?.open).toBe(false);
  expect(panel.querySelector('[role=alert]')).toBeNull();
});

it('prioritizes changed chat fingerprints and keeps unavailable members visible', async () => {
  const { fixture, service } = await setup({
    ...pendingRecovery,
    peers: [
      { user: 'bob', fingerprint: 'bob-print', verified: false, changed: false, needsDevice: true },
      { user: 'carol', fingerprint: 'carol-print', verified: false, changed: true },
    ],
  });
  const panel = fixture.nativeElement as HTMLElement;
  expect(panel.querySelector('[role=alert]')?.textContent).toContain('chat key changed');
  expect(panel.querySelector('p strong')?.textContent).toContain('bob');
  expect(panel.querySelector('details[open] li strong')?.textContent).toContain('carol');
  expect(panel.querySelector('details[open] li')?.textContent).toContain('Verify fingerprint');
  expect(service.verify).not.toHaveBeenCalled();
});

it('offers one primary passkey restore action and makes manual recovery immediately available without it', async () => {
  const { fixture, dialog, service } = await setup(
    { ...unregistered, registered: true, expected: 'current' },
    false,
    null,
  );
  Object.defineProperty(dialog, 'supported', { value: true, configurable: true });
  service.history.status.mockResolvedValue({ credential: 'example' });
  await dialog['refresh']();
  fixture.detectChanges();
  const panel = fixture.nativeElement as HTMLElement;
  expect(panel.querySelector('h2')?.textContent).toContain('Restore chats');
  expect(panel.textContent).toContain('Restore with a passkey');
  expect(panel.querySelector('details')?.open).toBe(false);
  panel.querySelector('summary')?.click();
  expect(panel.querySelector('input')?.closest('details')?.open).toBe(true);
  Object.defineProperty(dialog, 'supported', { value: false });
  await dialog['refresh']();
  fixture.detectChanges();
  expect(panel.textContent).not.toContain('Restore with a passkey');
  expect(panel.querySelector('input')?.closest('details')?.open).toBe(true);
  Object.defineProperty(dialog, 'supported', { value: true });
  service.history.status.mockResolvedValue(null);
  await dialog['refresh']();
  fixture.detectChanges();
  expect(panel.querySelector('input')?.closest('details')?.open).toBe(true);
  expect(panel.textContent).not.toContain('Restore with a passkey');
});

it('guides a new browser to the original device until a passkey backup is available', async () => {
  const { fixture, dialog, service } = await setup(
    { ...unregistered, registered: true, expected: 'current' },
    false,
    null,
  );
  const panel = fixture.nativeElement as HTMLElement;
  expect(panel.textContent).toContain('Home → Chat backup');
  expect(panel.textContent).toContain('Show recovery code');
  expect(panel.textContent).not.toContain('Replace the key');
  expect(panel.querySelector('input')?.closest('details')?.open).toBe(true);
  Object.defineProperty(dialog, 'supported', { value: true });
  await dialog['refresh']();
  fixture.detectChanges();
  expect(panel.textContent).toContain('Back up with a passkey');
  expect(panel.querySelector('p')?.textContent).toContain('Refresh');
  expect(panel.textContent).not.toContain('Restore with a passkey');

  service.history.status.mockResolvedValue({ credential: 'example' });
  await dialog['refresh']();
  fixture.detectChanges();
  expect(panel.textContent).toContain('Restore with a passkey');
  expect(panel.textContent).not.toContain('Home → Chat backup');
  expect(panel.textContent).not.toContain('Show recovery code');
});

const locked: KeyStatus = { ...unregistered, registered: true, expected: 'current' };

it('returns from code recovery without asking for the same code to set up a backup', async () => {
  const { dialog, service, notify, ref } = await setup(locked, false, null);
  dialog['recoveryCode'].setValue('incorrect');
  service.restore.mockRejectedValueOnce(new Error('Invalid code'));
  await dialog['restoreKey']();
  expect(dialog['error']()).toContain('Check your recovery code');
  expect(dialog['busy']()).toBe(false);
  expect(ref.close).not.toHaveBeenCalled();
  expect(notify.success).not.toHaveBeenCalled();

  dialog['recoveryCode'].setValue('saved-code');
  await dialog['restoreKey']();
  expect(service.restore).toHaveBeenLastCalledWith(
    'alice',
    'saved-code',
    null,
    expect.any(Function),
  );
  expect(dialog['recoveryCode'].value).toBe('');
  expect(service.inspectRecovery).toHaveBeenCalledOnce();
  expect(service.enableHistory).not.toHaveBeenCalled();
  expect(ref.close).toHaveBeenCalledOnce();
  expect(notify.success).toHaveBeenCalledExactlyOnceWith('Chat access restored');
});

it('keeps canceled passkey recovery open and closes only after a successful retry', async () => {
  const { dialog, service, notify, ref } = await setup(locked);
  Object.defineProperty(dialog, 'supported', { value: true });
  service.history.status.mockResolvedValue({ credential: 'example' });
  await dialog['refresh']();
  service.restorePasskey.mockRejectedValueOnce(new DOMException('Canceled', 'NotAllowedError'));
  await dialog['passkey']();
  expect(dialog['error']()).toContain('canceled');
  expect(ref.disableClose).toBe(false);
  expect(notify.success).not.toHaveBeenCalled();
  expect(ref.close).not.toHaveBeenCalled();

  await dialog['passkey']();
  expect(service.restorePasskey).toHaveBeenCalledTimes(2);
  expect(service.enableHistory).not.toHaveBeenCalled();
  expect(ref.close).toHaveBeenCalledOnce();
  expect(notify.success).toHaveBeenCalledExactlyOnceWith('Chat access restored');
});

it('leaves the backup creation status visible without reporting a restore', async () => {
  const { dialog, fixture, service, notify, ref } = await setup(pendingRecovery);
  Object.defineProperty(dialog, 'supported', { value: true });
  service.inspect.mockResolvedValue({ ...pendingRecovery, archiveUnlocked: true });
  service.history.status.mockResolvedValue({ credential: 'example' });
  await dialog['passkey']();
  fixture.detectChanges();
  expect(service.enableHistory).toHaveBeenCalledOnce();
  expect(service.restorePasskey).not.toHaveBeenCalled();
  expect(fixture.nativeElement.textContent).toContain('Passkey backup is on');
  expect(ref.close).not.toHaveBeenCalled();
  expect(notify.success).not.toHaveBeenCalled();
});

it.each(['account', 'dialog'] as const)(
  'ignores a late restore result after the %s changes',
  async (change) => {
    const { dialog, service, active, ref, notify } = await setup(locked);
    dialog['recoveryCode'].setValue('saved-code');
    let finish!: () => void;
    service.restore.mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));
    const work = dialog['restoreKey']();
    expect(service.restore).toHaveBeenCalledOnce();
    expect(ref.close).not.toHaveBeenCalled();
    expect(notify.success).not.toHaveBeenCalled();
    if (change === 'account') active.set(false);
    else ref.getState.mockReturnValue(MatDialogState.CLOSING);
    finish();
    await work;
    expect(dialog['recoveryCode'].value).toBe('');
    expect(notify.success).not.toHaveBeenCalled();
    if (change === 'dialog') expect(ref.close).not.toHaveBeenCalled();
  },
);
