import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { vi } from 'vitest';
import { AuthService } from '../../core/auth.service';
import { ClubService } from '../../core/club.service';
import { type ChannelOverview } from './chat.data';
import { ChatService } from './chat.service';
import { LocalChatReader, type LocalSearchHit } from './local-chat-reader.service';
import { SearchDialog } from './search.dialog';
import { SealedChatService } from './sealed-chat.service';

const hit: LocalSearchHit = {
  id: 'hit',
  channel_id: 'channel',
  sender_id: 'bob',
  body: 'Private search result',
  expires_at: null,
  created_at: '2026-12-22T13:00:00Z',
  updated_at: '2026-12-22T13:00:00Z',
};

function setup() {
  const user = signal<{ id: string } | null>({ id: 'alice' });
  const revision = signal(0);
  const channel = { id: 'channel', slug: 'general', name: 'General' };
  const membership = signal({ user_id: 'alice', club_id: 'club', status: 'active' });
  const channels = signal([channel as ChannelOverview]);
  const searchPage = vi.fn<LocalChatReader['searchPage']>().mockResolvedValue({
    hits: [hit],
    next: undefined,
  });
  const refreshHits = vi.fn<LocalChatReader['refreshHits']>().mockResolvedValue([hit]);
  const close = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      {
        provide: MAT_DIALOG_DATA,
        useValue: { clubId: 'club', myId: 'alice', chats: [channel], names: {} },
      },
      { provide: MatDialogRef, useValue: { close } },
      { provide: AuthService, useValue: { user } },
      { provide: ClubService, useValue: { membership, hasAccess: () => true } },
      { provide: ChatService, useValue: { channels } },
      { provide: SealedChatService, useValue: { revision, verificationRevision: signal(0) } },
      { provide: LocalChatReader, useValue: { searchPage, refreshHits } },
    ],
  }).overrideComponent(SearchDialog, { set: { template: '', imports: [] } });
  const fixture = TestBed.createComponent(SearchDialog);
  fixture.detectChanges();
  return {
    fixture,
    view: fixture.componentInstance,
    user,
    revision,
    channels,
    searchPage,
    refreshHits,
    close,
  };
}

it('hides results immediately after forgetting keys and discards an in-flight reply on sign-out', async () => {
  const { fixture, view, user, revision, searchPage, close } = setup();
  view['start']('private search');
  await view['loadPage']();
  expect(view['hits']()).toEqual([hit]);

  let finish!: (value: { hits: LocalSearchHit[]; next: undefined }) => void;
  searchPage.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
  const loading = view['loadPage']();
  revision.update((n) => n + 1);
  expect(view['hits']()).toEqual([]);

  user.set(null);
  finish({ hits: [hit], next: undefined });
  await loading;
  fixture.detectChanges();
  expect(view['hits']()).toEqual([]);
  expect(close).toHaveBeenCalledWith();
});

it('refuses to open a hit deleted after the search rendered', async () => {
  const { view, refreshHits, close } = setup();
  view['start']('private search');
  await view['loadPage']();
  refreshHits.mockResolvedValueOnce([]);
  await view['pick'](hit);
  expect(view['hits']()).toEqual([]);
  expect(close).not.toHaveBeenCalled();
});

it('rechecks a search response when a chat changes while it is in flight', async () => {
  const { view, channels, searchPage, refreshHits } = setup();
  view['start']('private search');
  let finish!: (value: { hits: LocalSearchHit[]; next: undefined }) => void;
  searchPage.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
  refreshHits.mockResolvedValueOnce([]);
  const loading = view['loadPage']();
  channels.update((list) => [...list]);
  finish({ hits: [hit], next: undefined });
  await loading;
  expect(refreshHits).toHaveBeenCalledOnce();
  expect(view['hits']()).toEqual([]);
});
