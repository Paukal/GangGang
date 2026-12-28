import { RotationData } from '../rotation/rotation.data';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { EMPTY } from 'rxjs';
import { afterEach, vi } from 'vitest';
import { AuthService } from '../../core/auth.service';
import { NotifyService } from '../../core/notify.service';
import { ClubService } from '../../core/club.service';
import { PresenceService } from '../../core/presence.service';
import { ThemeService } from '../../core/theme.service';
import { AvatarUrlService } from '../../shared/ui/avatar';
import { CallService } from '../calls/call.service';
import { ClubEmojiService } from '../emoji/club-emoji.service';
import { MembersData } from '../members/members.data';
import { PollsData } from '../polls/polls.data';
import { ScoresData } from '../scores/scores.data';
import { ChannelPage } from './channel.page';
import { ChatData, ChatRetryExpired } from './chat.data';
import { ChatService } from './chat.service';
import { LiveLocationService } from './live-location.service';
import { outboxFor, readDraft } from './chat-storage';

async function setup() {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => values.set(k, v),
    removeItem: (k: string) => values.delete(k),
  });
  const user = signal({ id: 'alice' });
  const send = vi.fn().mockResolvedValue({ id: 'saved' });
  const sendLocation = vi.fn();
  const start = vi.fn();
  const uploadPhoto = vi.fn().mockResolvedValue('path');
  const empty = async () => [];
  const chat = {
    channelBySlug: async () => ({ id: 'room', club_id: 'club', slug: 'general' }),
    messages: empty,
    refreshClock: async () => {},
    myReadAt: async () => null,
    voicePlays: async () => new Map(),
    scheduled: empty,
    reactions: empty,
    readStates: empty,
    pinned: empty,
    markRead: vi.fn(),
    touchChatView: vi.fn(async () => undefined),
    channelChanges: () => EMPTY,
    reactionChanges: () => EMPTY,
    readStateChanges: () => EMPTY,
    typing: () => ({ typing$: EMPTY, close: vi.fn() }),
    send,
    sendLocation,
    myGambleTurn: async () => null,
    uploadPhoto,
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: RotationData, useValue: {} },
      { provide: ScoresData, useValue: { forClub: async () => [] } },
      { provide: NotifyService, useValue: { success: vi.fn(), error: vi.fn() } },
      { provide: LiveLocationService, useValue: { start } },
      { provide: AuthService, useValue: { user } },
      { provide: ClubService, useValue: { clubId: () => 'club' } },
      { provide: ChatData, useValue: chat },
      { provide: ChatService, useValue: { openChannelId: signal(null), clearUnread: vi.fn() } },
      { provide: MembersData, useValue: { list: empty } },
      { provide: PollsData, useValue: { changes: () => EMPTY, openForChannel: empty } },
      ...[CallService, PresenceService, ThemeService, AvatarUrlService, ClubEmojiService].map(
        (provide) => ({ provide, useValue: {} }),
      ),
    ],
  }).overrideComponent(ChannelPage, { set: { template: '', imports: [] } });
  const fixture = TestBed.createComponent(ChannelPage);
  fixture.componentRef.setInput('slug', 'general');
  fixture.detectChanges();
  await fixture.whenStable();
  const page = fixture.componentInstance;
  await vi.waitFor(() => expect(page['channel']()?.id).toBe('room'));
  return { fixture, page, user, send, uploadPhoto, sendLocation, start };
}

describe('chat composer ownership', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('rejects stale input before the account-change effect clears the form', async () => {
    const { page, user, send } = await setup();
    page['form'].controls.body.setValue('Alice draft');
    page['saveDraft']();
    expect(readDraft('alice', 'room')).toBe('Alice draft');
    user.set({ id: 'bob' });
    page['saveDraft']();
    await page.submit();
    expect(send).not.toHaveBeenCalled();
    expect(readDraft('bob', 'room')).toBe('');
    expect(outboxFor('bob', 'room')).toEqual([]);
  });

  it('finishes an accepted upload when its sender leaves the page', async () => {
    const { page, fixture, send, uploadPhoto } = await setup();
    page['picked'].set([
      { url: 'blob:preview', photo: { blob: new Blob(), width: 2, height: 2, ext: 'jpg' } },
    ]);
    const submitted = page.submit();
    expect(uploadPhoto).toHaveBeenCalled();
    fixture.destroy();
    await submitted;
    expect(send).toHaveBeenCalledWith(
      'alice',
      'room',
      '',
      expect.any(String),
      [{ path: 'path', w: 2, h: 2 }],
      [],
      false,
      null,
      null,
      undefined,
      { viewOnce: false, gift: false },
    );
  });

  it('continues a committed live share after navigation only for its owner', async () => {
    const { fixture, page, sendLocation, start } = await setup();
    vi.stubGlobal('navigator', {
      geolocation: {
        getCurrentPosition: (success: (p: unknown) => void) =>
          success({ coords: { latitude: 0, longitude: 0, accuracy: 1 } }),
      },
    });
    const until = new Date(Date.now() + 60000).toISOString();
    sendLocation.mockImplementationOnce(async () => {
      fixture.destroy();
      return { id: 'share', live_until: until };
    });
    await page['shareLocation'](15);
    expect(start).toHaveBeenCalledWith('share', Date.parse(until), { lat: 0, lng: 0, acc: 1 });
  });

  it('does not finish another account’s upload under the new session', async () => {
    const { page, user, send, uploadPhoto } = await setup();
    page['picked'].set([
      { url: 'blob:preview', photo: { blob: new Blob(), width: 2, height: 2, ext: 'jpg' } },
    ]);
    uploadPhoto.mockImplementationOnce(async () => {
      user.set({ id: 'bob' });
      return 'path';
    });
    await page.submit();
    expect(uploadPhoto).toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('reports an expired timer refused by the server and clears the retry', async () => {
    const { page, send } = await setup();
    page['setTimer'](60);
    page['form'].controls.body.setValue('timed');
    send.mockRejectedValueOnce(new ChatRetryExpired());
    await page.submit();
    expect(TestBed.inject(NotifyService).error).toHaveBeenCalledWith(
      null,
      expect.stringContaining('expired'),
    );
    expect(page['messages']()).toEqual([]);
    expect(outboxFor('alice', 'room')).toEqual([]);
  });

  it.each([true, false])(
    'warns and frees the preview after a slow upload (failure: %s)',
    async (failed) => {
      const { page, send, uploadPhoto } = await setup();
      const revokeObjectURL = vi.fn();
      vi.stubGlobal('URL', { revokeObjectURL });
      page['setTimer'](60);
      page['picked'].set([
        { url: 'blob:timed', photo: { blob: new Blob(), width: 2, height: 2, ext: 'jpg' } },
      ]);
      const now = Date.now();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
      try {
        uploadPhoto.mockImplementationOnce(async () => {
          clock.mockReturnValue(now + 61000);
          if (failed) throw new Error('Upload failed');
          return 'path';
        });
        await page.submit();
        expect(send).not.toHaveBeenCalled();
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:timed');
        expect(TestBed.inject(NotifyService).error).toHaveBeenCalledWith(
          null,
          expect.stringContaining('expired'),
        );
        expect(page['messages']()).toEqual([]);
      } finally {
        clock.mockRestore();
      }
    },
  );

  it('does not report a timeout after realtime already confirmed delivery', async () => {
    const { page, send } = await setup();
    page['setTimer'](60);
    page['form'].controls.body.setValue('confirmed');
    send.mockImplementationOnce(async () => {
      const confirmed = { ...page['messages']()[0], id: 'confirmed', pending: false };
      page['upsert'](confirmed);
      throw new ChatRetryExpired();
    });
    await page.submit();
    expect(TestBed.inject(NotifyService).error).not.toHaveBeenCalled();
    expect(page['messages']()[0].id).toBe('confirmed');
  });

  it('keeps timed text queued while the new server function is unavailable', async () => {
    const { page, send } = await setup();
    page['setTimer'](60);
    page['form'].controls.body.setValue('timed');
    send.mockRejectedValueOnce({ code: 'PGRST202' });
    await page.submit();
    expect(page['messages']()[0].waiting).toBe(true);
    expect(outboxFor('alice', 'room')[0].body).toBe('timed');
  });
});
