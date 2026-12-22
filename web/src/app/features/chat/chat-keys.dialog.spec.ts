import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef, MatDialogState } from '@angular/material/dialog';
import { By } from '@angular/platform-browser';
import { of } from 'rxjs';
import { vi } from 'vitest';
import { AuthService } from '../../core/auth.service';
import { ClubService } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { ChannelEncryptionSettings } from './channel-encryption-settings';
import { ChatKeysDialog, type ChatKeysData } from './chat-keys.dialog';
import { ChatData, type Channel } from './chat.data';
import { SealedChatService, type KeyStatus } from './sealed-chat.service';

async function setup(
  status: KeyStatus | null,
  localKeys = status?.unlocked ?? false,
  details?: Channel,
) {
  const active = signal(true);
  const save = vi.fn().mockResolvedValue(undefined);
  const service = {
    inspect: status
      ? vi.fn().mockResolvedValue(status)
      : vi.fn().mockRejectedValue(new Error('offline')),
    hasLocalKeys: vi.fn().mockResolvedValue(localKeys),
    forget: vi.fn().mockResolvedValue(undefined),
    prepare: vi.fn().mockResolvedValue({ code: 'example-code', save }),
    verify: vi.fn().mockResolvedValue(undefined),
  };
  const ref = { getState: () => MatDialogState.OPEN, close: vi.fn(), disableClose: false };
  const modeChanged = vi.fn();
  const setChannelSealedOnly = vi.fn();
  const data: ChatKeysData = {
    user: 'alice',
    channel: 'room',
    nameOf: (user) => user,
    active,
    details,
    modeChanged,
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: MAT_DIALOG_DATA, useValue: data },
      { provide: MatDialogRef, useValue: ref },
      { provide: SealedChatService, useValue: service },
      { provide: AuthService, useValue: { user: () => ({ id: 'alice' }) } },
      {
        provide: ClubService,
        useValue: {
          membership: () => ({ user_id: 'alice', club_id: 'club' }),
          isAdmin: () => true,
        },
      },
      { provide: ChatData, useValue: { setChannelSealedOnly } },
      { provide: NotifyService, useValue: { success: vi.fn(), error: vi.fn() } },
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
    service,
    save,
    active,
    ref,
    fixture,
    setChannelSealedOnly,
    modeChanged,
  };
}

const unregistered: KeyStatus = {
  registered: false,
  unlocked: false,
  fingerprint: null,
  expected: null,
  peers: [],
};

it('holds the dialog open while saving and keeps the new mode after backing out of key creation', async () => {
  const channel = {
    id: 'room',
    club_id: 'club',
    kind: 'general',
    sealed_only: true,
    is_archived: false,
  } as Channel;
  const { dialog, service, fixture, ref, setChannelSealedOnly, modeChanged } = await setup(
    unregistered,
    false,
    channel,
  );
  const control = fixture.debugElement.query(By.directive(ChannelEncryptionSettings))
    .componentInstance as ChannelEncryptionSettings;
  let finish!: (required: boolean) => void;
  setChannelSealedOnly.mockReturnValueOnce(new Promise<boolean>((resolve) => (finish = resolve)));

  const change = control['changeMode']();
  expect(ref.disableClose).toBe(true);
  fixture.detectChanges();
  const close = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find(
    (button) => button.textContent.trim() === 'Close',
  );
  expect(close?.disabled).toBe(true);
  await dialog['prepareKey'](false);
  expect(service.prepare).not.toHaveBeenCalled();

  await vi.waitFor(() => expect(setChannelSealedOnly).toHaveBeenCalledWith('alice', 'room', false));
  finish(false);
  await change;
  expect(modeChanged).toHaveBeenCalledExactlyOnceWith(false);
  expect(ref.disableClose).toBe(false);

  await dialog['prepareKey'](false);
  fixture.detectChanges();
  expect(fixture.debugElement.query(By.directive(ChannelEncryptionSettings))).toBeNull();
  dialog['discardKey']();
  await vi.waitFor(() => expect(dialog['busy']()).toBe(false));
  fixture.detectChanges();
  expect(fixture.nativeElement.textContent).toContain('Require encrypted messages');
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
  expect(fixture.nativeElement.textContent).toContain('Signing in alone cannot replace a key');
  expect(fixture.nativeElement.textContent).not.toContain('Replace chat key');
  await dialog['prepareKey'](true);
  expect(service.prepare).not.toHaveBeenCalled();
});
