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
import { LocalChatReader } from './local-chat-reader.service';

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

function setup(read: SealedChatService['readDraft'], list = [dm]) {
  const user = signal<{ id: string } | null>({ id: 'alice' });
  const membership = signal({ user_id: 'alice', club_id: 'club', status: 'active' });
  const revision = signal(0);
  const channels = signal(list);
  const readDraft = vi.fn(read);
  const preview = vi.fn(
    async (_user: string, _channel: ChannelOverview): Promise<string | null> => null,
  );

  TestBed.configureTestingModule({
    providers: [
      { provide: AuthService, useValue: { user, generation: () => 1 } },
      {
        provide: ClubService,
        useValue: { membership, clubId: () => membership().club_id, hasAccess: () => true },
      },
      {
        provide: SealedChatService,
        useValue: { revision, readDraft, verificationRevision: signal(0) },
      },
      { provide: LocalChatReader, useValue: { preview } },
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
  return { fixture, page, readDraft, channels, user, membership, revision, preview };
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
    expect(readDraft).toHaveBeenCalledWith('alice', dm.id, undefined);
    expect(page['draftOf'](dm.id)).toBe('My private draft');
    expect(page['draftOf'](group.id)).toBeNull();
  } finally {
    for (const key of legacyKeys) localStorage.removeItem(key);
  }
});

it('excludes a submitted draft without removing its expired queue entry', async () => {
  const key = 'gg-sealed-outbox:alice';
  const snapshot = JSON.stringify([
    {
      sender_id: 'alice',
      client_id: 'submitted',
      channel_id: dm.id,
      created_at: '2026-01-01T00:00:00Z',
      expires_at: '2026-01-01T00:01:00Z',
      body: 'Encrypted message',
      draftCiphertext: 'submitted snapshot',
    },
  ]);
  localStorage.setItem(key, snapshot);
  try {
    const { page, readDraft } = setup(
      async (_user, id, submitted) =>
        submitted?.has('submitted snapshot') ? '' : 'Draft for ' + id,
      [dm, group],
    );
    await vi.waitFor(() => expect(page['draftOf'](group.id)).toBe('Draft for ' + group.id));
    expect(readDraft).toHaveBeenCalledWith('alice', dm.id, new Set(['submitted snapshot']));
    expect(page['direct']()).toEqual([]);
    expect(localStorage.getItem(key)).toBe(snapshot);
  } finally {
    localStorage.removeItem(key);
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
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));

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
    await vi.waitFor(() =>
      expect(readDraft).toHaveBeenLastCalledWith(
        change === 'account' ? 'bob' : 'alice',
        dm.id,
        undefined,
      ),
    );
    expect(page['draftOf'](dm.id)).toBeNull();
  },
);

it('shows decrypted previews only for the current channel, row and keys', async () => {
  const { fixture, page, channels, revision, preview } = setup(async () => '', []);
  const current = {
    ...dm,
    last_message: {
      body: 'Encrypted message',
      kind: 'user',
      created_at: '2026-12-22T13:00:00Z',
      deleted: false,
      sender_id: 'bob',
      sender_first_name: 'Bob',
    },
  } satisfies ChannelOverview;
  preview.mockResolvedValueOnce('First sealed message');
  channels.set([current]);
  fixture.detectChanges();
  await vi.waitFor(() => expect(page['preview'](current)).toBe('Bob: First sealed message'));
  expect(page['preview']({ ...current, is_member: false })).toBe('Bob: Encrypted message');
  expect(
    page['preview']({
      ...current,
      last_message: { ...current.last_message, created_at: '2026-12-22T13:01:00Z' },
    }),
  ).toBe('Bob: Encrypted message');

  let finish!: (text: string) => void;
  preview.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
  channels.set([current]);
  fixture.detectChanges();
  revision.update((n) => n + 1);
  expect(page['preview'](current)).toBe('Bob: Encrypted message');
  finish('Late sealed message');
  fixture.detectChanges();
  await fixture.whenStable();
  expect(page['preview'](current)).toBe('Bob: Encrypted message');
});
