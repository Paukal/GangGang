import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatBottomSheet } from '@angular/material/bottom-sheet';
import { MatDialog } from '@angular/material/dialog';
import { Router } from '@angular/router';
import { vi } from 'vitest';
import { AuthService } from '../../core/auth.service';
import { ClubService } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { ClubEmojiService } from '../emoji/club-emoji.service';
import { MembersData } from '../members/members.data';
import { ChatListPage } from './chat-list.page';
import { ChatData, type ChannelOverview } from './chat.data';
import { ChatService } from './chat.service';
import { SealedChatService } from './sealed-chat.service';

const dm = {
  id: 'private-chat',
  visibility: 'members',
  is_member: true,
  kind: 'direct',
  last_message: null,
} as ChannelOverview;
const group = {
  ...dm,
  id: 'group-chat',
  visibility: 'everyone',
  is_member: false,
  kind: 'public',
} as ChannelOverview;

function setup(read: (user: string, id: string) => Promise<string>, list = [dm]) {
  const user = signal<{ id: string } | null>({ id: 'alice' });
  const membership = signal({ user_id: 'alice', club_id: 'club', status: 'active' });
  const revision = signal(0);
  const channels = signal(list);
  const readDraft = vi.fn(read);

  TestBed.configureTestingModule({
    providers: [
      { provide: AuthService, useValue: { user } },
      {
        provide: ClubService,
        useValue: { membership, clubId: () => membership().club_id, hasAccess: () => true },
      },
      { provide: SealedChatService, useValue: { revision, readDraft } },
      { provide: ChatService, useValue: { channels, refresh: async () => {} } },
      { provide: MembersData, useValue: { list: async () => [] } },
      ...[ClubEmojiService, NotifyService, Router, MatDialog, MatBottomSheet, ChatData].map(
        (provide) => ({ provide, useValue: {} }),
      ),
    ],
  }).overrideComponent(ChatListPage, { set: { template: '', imports: [] } });
  const fixture = TestBed.createComponent(ChatListPage);
  const page = fixture.componentInstance;
  fixture.detectChanges();
  return { fixture, page, readDraft, channels, user, membership, revision };
}

it('shows a private chat with an encrypted draft and ignores legacy drafts', async () => {
  const legacyKeys = ['gg-draft:' + group.id, 'gg-draft:alice:' + group.id];
  for (const key of legacyKeys) localStorage.setItem(key, 'Legacy plaintext');
  try {
    const { page, readDraft } = setup(
      async (_user, id) => (id === dm.id ? '  My\nprivate draft  ' : ''),
      [group, dm],
    );
    await vi.waitFor(() => expect(page['direct']()).toEqual([dm]));
    expect(readDraft).toHaveBeenCalledWith('alice', dm.id);
    expect(page['draftOf'](dm.id)).toBe('My private draft');
    expect(page['draftOf'](group.id)).toBeNull();
  } finally {
    for (const key of legacyKeys) localStorage.removeItem(key);
  }
});

it.each(['account', 'key'] as const)(
  'hides old previews immediately and discards pending reads after a %s change',
  async (change) => {
    const { fixture, page, readDraft, channels, user, membership, revision } = setup(
      async () => 'Alice draft',
    );
    await vi.waitFor(() => expect(page['draftOf'](dm.id)).toBe('Alice draft'));
    let finish!: (text: string) => void;
    readDraft
      .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
      .mockRejectedValue(new Error('Draft unavailable'));
    channels.set([dm]);
    fixture.detectChanges();
    expect(finish).toBeTypeOf('function');

    if (change === 'account') {
      user.set({ id: 'bob' });
      membership.update((current) => ({ ...current, user_id: 'bob' }));
    } else {
      revision.update((value) => value + 1);
    }

    expect(page['draftOf'](dm.id)).toBeNull();
    expect(page['direct']()).toEqual([]);
    finish('Late Alice draft');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(readDraft).toHaveBeenLastCalledWith(change === 'account' ? 'bob' : 'alice', dm.id);
    expect(page['draftOf'](dm.id)).toBeNull();
  },
);
