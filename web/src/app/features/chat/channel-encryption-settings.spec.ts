import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { Subject, of } from 'rxjs';
import { vi } from 'vitest';
import { AuthService } from '../../core/auth.service';
import { ClubService } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { ChannelEncryptionSettings } from './channel-encryption-settings';
import { ChatData, type Channel } from './chat.data';

function setup(overrides: Partial<Channel> = {}) {
  const channel = {
    id: 'group',
    kind: 'general',
    club_id: 'club',
    is_archived: false,
    sealed_only: false,
    ...overrides,
  } as Channel;
  const user = signal({ id: 'alice' });
  const isAdmin = signal(true);
  const confirmation = new Subject<boolean>();
  const open = vi.fn().mockReturnValue({ afterClosed: () => confirmation });
  const setChannelSealedOnly = vi
    .fn()
    .mockImplementation(async (_user, _channel, required) => required);
  const notify = { success: vi.fn(), error: vi.fn() };
  TestBed.configureTestingModule({
    providers: [
      { provide: AuthService, useValue: { user } },
      {
        provide: ClubService,
        useValue: {
          membership: () => ({ user_id: 'alice', club_id: 'club' }),
          isAdmin,
        },
      },
      { provide: MatDialog, useValue: { open } },
      { provide: ChatData, useValue: { setChannelSealedOnly } },
      { provide: NotifyService, useValue: notify },
    ],
  });
  const fixture = TestBed.createComponent(ChannelEncryptionSettings);
  fixture.componentRef.setInput('channel', channel);
  fixture.detectChanges();
  return { fixture, user, isAdmin, confirmation, open, setChannelSealedOnly, notify, channel };
}

describe('channel encryption requirement', () => {
  it('lets an admin require encryption and reverse the setting', async () => {
    const { fixture, confirmation, open, setChannelSealedOnly } = setup();
    const settings = fixture.componentInstance;
    const changed = vi.fn();
    settings.modeChanged.subscribe(changed);
    const change = settings['changeMode']();
    expect(setChannelSealedOnly).not.toHaveBeenCalled();
    confirmation.next(true);
    await change;
    expect(setChannelSealedOnly).toHaveBeenLastCalledWith('alice', 'group', true);
    expect(changed).toHaveBeenLastCalledWith(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('New messages must be encrypted.');

    open.mockReturnValueOnce({ afterClosed: () => of(true) });
    await settings['changeMode']();
    expect(setChannelSealedOnly).toHaveBeenLastCalledWith('alice', 'group', false);
    expect(changed).toHaveBeenLastCalledWith(false);
  });

  it('preserves the current mode when cancelled or rejected', async () => {
    const { fixture, confirmation, open, notify, setChannelSealedOnly } = setup();
    const settings = fixture.componentInstance;
    const change = settings['changeMode']();
    confirmation.next(false);
    await change;
    expect(setChannelSealedOnly).not.toHaveBeenCalled();

    open.mockReturnValueOnce({ afterClosed: () => of(true) });
    const error = new Error('Rejected');
    setChannelSealedOnly.mockRejectedValueOnce(error);
    await settings['changeMode']();
    expect(notify.error).toHaveBeenCalledWith(error, expect.any(String));
    expect(settings['required']()).toBe(false);
  });

  it.each(['account', 'channel', 'role'])(
    'aborts confirmation when the %s changes',
    async (scope) => {
      const { fixture, user, isAdmin, channel, confirmation, setChannelSealedOnly } = setup();
      const change = fixture.componentInstance['changeMode']();
      if (scope === 'account') user.set({ id: 'bob' });
      if (scope === 'channel')
        fixture.componentRef.setInput('channel', { ...channel, id: 'other' });
      if (scope === 'role') isAdmin.set(false);
      confirmation.next(true);
      await change;
      expect(setChannelSealedOnly).not.toHaveBeenCalled();
    },
  );

  it('ignores a saved response after the account changes', async () => {
    const { fixture, user, open, setChannelSealedOnly, notify } = setup();
    const settings = fixture.componentInstance;
    const changed = vi.fn();
    settings.modeChanged.subscribe(changed);
    let finish!: (required: boolean) => void;
    setChannelSealedOnly.mockReturnValueOnce(new Promise<boolean>((resolve) => (finish = resolve)));
    open.mockReturnValueOnce({ afterClosed: () => of(true) });
    const change = settings['changeMode']();
    await vi.waitFor(() => expect(setChannelSealedOnly).toHaveBeenCalledOnce());
    user.set({ id: 'bob' });
    finish(true);
    await change;
    expect(changed).not.toHaveBeenCalled();
    expect(notify.success).not.toHaveBeenCalled();
  });

  it.each([{ kind: 'direct' }, { is_archived: true }, { club_id: 'other' }])(
    'hides the setting outside a manageable channel',
    async (overrides) => {
      const { fixture, open } = setup(overrides);
      expect(fixture.nativeElement.querySelector('button')).toBeNull();
      await fixture.componentInstance['changeMode']();
      expect(open).not.toHaveBeenCalled();
    },
  );
});
