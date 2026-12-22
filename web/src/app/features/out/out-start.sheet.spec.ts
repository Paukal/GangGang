import { TestBed } from '@angular/core/testing';
import { MatBottomSheetRef } from '@angular/material/bottom-sheet';
import { vi } from 'vitest';
import { AuthService } from '../../core/auth.service';
import { ClubService } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { ChatData } from '../chat/chat.data';
import { SealedChatService } from '../chat/sealed-chat.service';
import { OutStartSheet } from './out-start.sheet';
import { OutService } from './out.service';

async function setup() {
  const status = {
    user_id: 'me',
    club_id: 'club',
    note: 'Picnic',
    mode: 'free',
    hype: 20,
    until: new Date().toISOString(),
  };
  const start = vi.fn().mockResolvedValue(status);
  const post = vi.fn();
  const keys = { unlocked: true, peers: [{ fingerprint: 'known' }] };
  const notify = { success: vi.fn(), error: vi.fn() };
  const dismiss = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      { provide: OutService, useValue: { start } },
      { provide: AuthService, useValue: { user: () => ({ id: 'me' }) } },
      { provide: ClubService, useValue: { clubId: () => 'club' } },
      { provide: NotifyService, useValue: notify },
      {
        provide: ChatData,
        useValue: { channelBySlug: async () => ({ id: 'room', club_id: 'club', name: 'Weekly' }) },
      },
      {
        provide: SealedChatService,
        useValue: { inspect: async () => keys, post, revision: () => 1 },
      },
      { provide: MatBottomSheetRef, useValue: { dismiss } },
    ],
  });
  const sheet = TestBed.runInInjectionContext(() => new OutStartSheet());
  await vi.waitFor(() => expect(sheet['destination']()?.id).toBe('room'));
  return { sheet, post, keys, start, notify, dismiss };
}
describe('optional status copy', () => {
  it('only sends a separate encrypted copy on request, with the original photo', async () => {
    const { sheet, post } = await setup();
    await sheet['post']();
    expect(post).not.toHaveBeenCalled();
    const photo = { blob: new Blob(), width: 10, height: 10, ext: 'webp' as const };
    sheet['photo'] = photo;
    sheet['alsoSend'] = true;
    await sheet['post']();
    expect(post).toHaveBeenCalledWith(
      'me',
      'room',
      expect.anything(),
      expect.stringContaining('Picnic'),
      [{ photo }],
      {},
      undefined,
      expect.any(Function),
    );
  });
  it('keeps the club status and reports an unsent copy when keys are unavailable', async () => {
    const { sheet, keys, start, post, notify, dismiss } = await setup();
    sheet['alsoSend'] = true;
    keys.unlocked = false;
    await sheet['post']();
    expect(start).toHaveBeenCalledTimes(1);
    expect(post).not.toHaveBeenCalled();
    expect(notify.error).toHaveBeenCalledWith(null, expect.stringContaining('Status posted'));
    expect(dismiss).toHaveBeenCalled();
  });
});
