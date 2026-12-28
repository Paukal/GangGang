import { ScoresData } from '../scores/scores.data';
import { RotationData } from '../rotation/rotation.data';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { IDBFactory } from 'fake-indexeddb';
import { EMPTY, Subject, of } from 'rxjs';
import { afterEach, vi } from 'vitest';
import { ShareService } from '../../core/share.service';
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
import { ChannelPage } from './channel.page';
import { ChatData, ChatRetryExpired, type ChannelOverview, type Message } from './chat.data';
import { ChatService } from './chat.service';
import { LiveLocationService } from './live-location.service';
import { outboxAdd, outboxFor, outboxRemove } from './chat-storage';
import { SealedChatService, type ComposerDraft } from './sealed-chat.service';

async function setup(shared = false, overlay = false) {
  vi.stubGlobal('indexedDB', new IDBFactory());
  const take = vi.fn(() => (shared ? { text: 'shared link', files: [] } : null));
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    get length() {
      return values.size;
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => values.set(k, v),
    removeItem: (k: string) => values.delete(k),
  });
  const user = signal({ id: 'alice' });
  const channels = signal<ChannelOverview[] | null>(null);
  const send = vi.fn().mockResolvedValue({ id: 'saved' });
  const inspected = { registered: true, unlocked: true, peers: [] };
  const encrypt = vi.fn().mockResolvedValue({
    sealed: 'signed-ciphertext',
    paths: [],
    roster: {},
    deadline: Date.now() + 60000,
  });
  const saveDraft = vi.fn();
  const clearDraft = vi.fn();
  const secure = {
    open: vi.fn().mockResolvedValue({ text: 'original', files: [] }),
    download: vi.fn(),
    revision: signal(0),
    verificationRevision: signal(0),
    recoveryRevision: signal(0),
    ensureChatKey: vi.fn().mockResolvedValue(undefined),
    hasLocalKeys: vi.fn().mockResolvedValue(true),
    releaseUploads: vi.fn(),
    recover: vi.fn().mockResolvedValue({ text: 'queued', media: [] }),
    submittedDraft: async () => 'encrypted-snapshot',
    clearSubmittedDraft: clearDraft,
    restoreRefusedDraft: vi.fn(),
    inspect: async () => {
      if (shared) await new Promise((r) => setTimeout(r, 15));
      return inspected;
    },
    encrypt,
    deliver: send,
    saveDraft,
    readComposerDraft: async (): Promise<ComposerDraft> => ({
      text: shared ? 'previous draft' : '',
    }),
    hasLegacyDraft: vi.fn().mockReturnValue(false),
    restoreLegacyDraft: vi.fn().mockResolvedValue('earlier draft'),
  };
  const empty = async () => [];
  const typing = vi.fn();
  const chat = {
    byIds: vi.fn().mockResolvedValue([]),
    messageLifetimes: vi.fn().mockResolvedValue([]),
    byClientId: vi.fn().mockResolvedValue(null),
    channelBySlug: async () => ({ id: 'room', club_id: 'club', slug: 'general' }),
    messages: vi.fn().mockResolvedValue([]),
    refreshClock: async () => {},
    myReadAt: async () => null,
    voicePlays: async () => new Map(),
    scheduled: empty,
    myGambleTurn: vi.fn().mockResolvedValue(null),
    gambles: vi.fn().mockResolvedValue(new Map()),
    myBets: vi.fn().mockResolvedValue(new Map()),
    myFreeOpens: vi.fn().mockResolvedValue(new Set()),
    openGambleFree: vi.fn().mockResolvedValue(undefined),
    reactions: empty,
    othersEdits: async () => new Map(),
    readStates: empty,
    channelMemberIds: vi.fn().mockResolvedValue(['alice']),
    pinned: vi.fn().mockResolvedValue([]),
    markRead: vi.fn(),
    markUnread: vi.fn().mockResolvedValue(undefined),
    touchChatView: vi.fn(async () => undefined),
    clearChannel: vi.fn().mockResolvedValue(1),
    setChannelWallpaper: vi.fn().mockResolvedValue('photo'),
    channelChanges: () => EMPTY,
    reactionChanges: () => EMPTY,
    readStateChanges: () => EMPTY,
    typing: () => ({ typing$: EMPTY, close: vi.fn(), send: typing }),
  };
  TestBed.configureTestingModule({
    providers: [
      {
        provide: ShareService,
        useValue: { take },
      },
      { provide: RotationData, useValue: {} },
      {
        provide: ScoresData,
        useValue: { forClub: vi.fn().mockResolvedValue([{ user_id: 'alice', points: 10 }]) },
      },
      { provide: NotifyService, useValue: { success: vi.fn(), error: vi.fn() } },
      { provide: LiveLocationService, useValue: {} },
      { provide: SealedChatService, useValue: secure },
      { provide: AuthService, useValue: { user } },
      {
        provide: ClubService,
        useValue: {
          clubId: () => 'club',
          isAdmin: () => true,
          membership: () => ({ user_id: user().id, status: 'active' }),
          hasAccess: () => true,
        },
      },
      { provide: ChatData, useValue: chat },
      {
        provide: ChatService,
        useValue: {
          channels,
          settingsChanges: new Subject<string>(),
          openChannelId: signal(null),
          clearUnread: vi.fn(),
          refresh: vi.fn(),
        },
      },
      { provide: MembersData, useValue: { list: empty } },
      { provide: PollsData, useValue: { changes: () => EMPTY, openForChannel: empty } },
      ...[CallService, PresenceService, ThemeService, AvatarUrlService, ClubEmojiService].map(
        (provide) => ({ provide, useValue: {} }),
      ),
    ],
  }).overrideComponent(ChannelPage, { set: { template: '', imports: [] } });
  const fixture = TestBed.createComponent(ChannelPage);
  fixture.componentRef.setInput('slug', 'general');
  fixture.componentRef.setInput('overlay', overlay);
  fixture.detectChanges();
  await fixture.whenStable();
  const page = fixture.componentInstance;
  await vi.waitFor(() => expect(page['keysReady']()).toBe(true));
  return {
    fixture,
    take,
    channels,
    page,
    user,
    send,
    encrypt,
    saveDraft,
    values,
    clearDraft,
    typing,
    secure,
    chat,
  };
}

describe('encrypted chat composer', () => {
  it('expires already opened direct messages, pinned snippets and reply excerpts at 24 hours', async () => {
    const { fixture, page, secure } = await setup();
    page['channel'].update((c) => ({ ...c!, kind: 'direct' }));
    const now = Date.now();
    const row = {
      id: 'pin',
      kind: 'user',
      body: 'Encrypted message',
      sender_id: 'alice',
      client_id: 'client',
      channel_id: 'room',
      created_at: new Date(now - 86390000).toISOString(),
      payload: { sealed: 'old' },
    } as unknown as Message;
    page['messages'].set([row]);
    page['pins'].set([row]);
    page['extraQuoted'].set(new Map([[row.id, row]]));
    fixture.detectChanges();
    await vi.waitFor(() => expect(page['quoteText'](row)).toBe('original'));
    const reads = secure.open.mock.calls.length;
    page['tick'].set(now + 10000);
    fixture.detectChanges();
    expect(page['quoteText'](row)).toBe('Message expired');
    expect(page['pinText'](row)).not.toContain('original');
    expect(page['items']()).toEqual([]);
    expect(secure.open.mock.calls).toHaveLength(reads);
  });

  it('allows an initial deep link but withdraws a previously listed room after access is removed', async () => {
    const { fixture, page, channels } = await setup();
    const row = {
      id: 'private',
      kind: 'user',
      channel_id: 'room',
      created_at: new Date().toISOString(),
      payload: { sealed: 'photo' },
    } as unknown as Message;
    page['messages'].set([row]);
    channels.set([]);
    expect(page['recipient']()).toBe(true);
    const current = {
      id: 'room',
      kind: 'public',
      visibility: 'everyone',
      is_member: false,
    } as ChannelOverview;
    channels.set([current]);
    fixture.detectChanges();
    expect(page['accessible']()).toBe(true);
    const active = page['messageGuard'](row);
    expect(active()).toBe(true);
    channels.set([]);
    fixture.detectChanges();
    expect(page['items']()).toEqual([]);
    expect(active()).toBe(false);
    expect(page['accessible']()).toBe(false);
    expect(page['recipient']()).toBe(false);
    page['channel'].update((c) => ({ ...c!, id: 'new-room' }));
    expect(page['accessible']()).toBe(true);
    channels.set([
      { ...current, id: 'new-room', expires_at: new Date(Date.now() - 1000).toISOString() },
    ]);
    expect(page['accessible']()).toBe(false);
  });

  it('keeps moderation and drafts but stops composing until a selected administrator rejoins', async () => {
    const { fixture, page, channels, chat, secure, encrypt, send, typing } = await setup();
    const listed = {
      id: 'room',
      visibility: 'members',
      kind: 'public',
      is_member: true,
    } as ChannelOverview;
    const legacy = {
      id: 'legacy',
      channel_id: 'room',
      kind: 'user',
      body: 'Earlier message',
      created_at: new Date().toISOString(),
    } as Message;
    page['channel'].update((c) => ({ ...c!, visibility: 'members' }));
    channels.set([listed]);
    page['messages'].set([legacy]);
    page['form'].controls.body.setValue('saved text');
    fixture.detectChanges();
    expect(page['canSubmit']()).toBe(true);
    const inspect = vi.spyOn(secure, 'inspect');
    channels.set([{ ...listed, is_member: false }]);
    expect(page['canPost']()).toBe(false);
    expect(page['keysReady']()).toBe(false);
    expect(page['canSubmit']()).toBe(false);
    expect(page['showKeyWarning']()).toBe(false);
    fixture.detectChanges();
    page['pickedIds'].set(new Set(['bob']));
    expect(page['retained'](legacy)).toBe(true);
    expect(page['canSwipeReply'](legacy)).toBe(false);
    page['startReply'](legacy);
    expect(page['replyingTo']()).toBeNull();
    page['onTyping']();
    page['refreshMissingKeys']();
    await page.submit();
    expect(typing).not.toHaveBeenCalled();
    expect(inspect).not.toHaveBeenCalled();
    expect(encrypt).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(page['form'].controls.body.value).toBe('saved text');
    inspect.mockResolvedValue({
      registered: true,
      unlocked: true,
      peers: [{ user: 'bob', fingerprint: 'bob-key', changed: false, verified: false }],
    } as unknown as Awaited<ReturnType<typeof secure.inspect>>);
    channels.set([listed]);
    fixture.detectChanges();
    await vi.waitFor(() => expect(page['canSubmit']()).toBe(true));
    const ask = vi
      .spyOn(page['dialog'], 'open')
      .mockReturnValue({ afterClosed: () => of(false) } as never);
    await page.submit();
    expect(ask).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        data: expect.objectContaining({ title: 'More people can read this draft' }),
      }),
    );
    expect(encrypt).not.toHaveBeenCalled();
    expect(chat.channelMemberIds).toHaveBeenCalledWith('room');
    expect(inspect).toHaveBeenCalledWith('alice', 'room');
    expect(page['form'].controls.body.value).toBe('saved text');
  });

  it('reloads only confirmed current posts and pins after a membership heartbeat and rejoin', async () => {
    const { fixture, page, channels, chat } = await setup();
    const listed = {
      id: 'room',
      visibility: 'members',
      kind: 'public',
      is_member: true,
    } as ChannelOverview;
    channels.set([listed]);
    const now = new Date().toISOString();
    const earlier = {
      id: 'old',
      kind: 'user',
      channel_id: 'room',
      created_at: now,
      updated_at: now,
      payload: { sealed: 'earlier' },
    } as unknown as Message;
    const queued = { ...earlier, id: 'queue', failed: true };
    const pin = { ...earlier, id: 'pin', pinned_at: now };
    const missing = { ...earlier, id: 'missing' };
    page['messages'].set([earlier, missing, queued]);
    page['pins'].set([pin]);
    page['form'].controls.body.setValue('leave my draft');
    fixture.detectChanges();
    await page['checkForClearedMessages']('room');
    expect(page['messages']()).toEqual([queued]);
    expect(page['pins']()).toEqual([]);
    channels.set([{ ...listed, is_member: false }]);
    fixture.detectChanges();
    await page['checkForClearedMessages']('room');
    page['upsert']({ ...earlier, id: 'late-before-rejoin' });
    expect(page['messages']()).toEqual([queued]);
    let finish!: (rows: Message[]) => void;
    chat.messages.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const deleted = { ...earlier, id: 'deleted', deleted_at: now };
    const expired = { ...earlier, id: 'expired', expires_at: '2000-01-01' };
    chat.pinned.mockResolvedValueOnce([pin, { ...expired, pinned_at: now }]);
    channels.set([listed]);
    fixture.detectChanges();
    expect(page['messages']()).toEqual([queued]);
    expect(page['pins']()).toEqual([]);
    const newer = { ...earlier, payload: { sealed: 'rechecked' } };
    finish([newer, deleted, expired]);
    await vi.waitFor(() => expect(page['pins']()).toEqual([pin]));
    expect(page['messages']()).toContain(queued);
    expect(page['messages']()).toContain(newer);
    expect(page['messages']()).toHaveLength(2);
    expect(page['form'].controls.body.value).toBe('leave my draft');
    channels.set([{ ...listed, unread: 2 }]);
    fixture.detectChanges();
    expect(chat.messages).toHaveBeenCalledTimes(2);
    expect(chat.pinned).toHaveBeenCalledTimes(2);
  });

  it('ignores a stale removal check after rejoining and retries a failed authorized reload', async () => {
    const { fixture, page, channels, chat } = await setup();
    const listed = {
      id: 'room',
      visibility: 'members',
      kind: 'public',
      is_member: true,
    } as ChannelOverview;
    channels.set([listed]);
    const row = {
      id: 'earlier',
      kind: 'user',
      channel_id: 'room',
      created_at: new Date().toISOString(),
      payload: { sealed: 'prior' },
    } as unknown as Message;
    page['messages'].set([row]);
    fixture.detectChanges();
    let finish!: (rows: Message[]) => void;
    chat.messageLifetimes.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const stale = page['checkForClearedMessages']('room');
    channels.set([{ ...listed, is_member: false }]);
    fixture.detectChanges();
    chat.messages.mockRejectedValueOnce(new Error('offline'));
    channels.set([listed]);
    fixture.detectChanges();
    await vi.waitFor(() => expect(page['rejoining']).toBe('pending'));
    expect(page['messages']()).toEqual([]);
    chat.messages.mockResolvedValueOnce([row]);
    await page['backfill']('room');
    expect(page['messages']()).toEqual([row]);
    finish([]);
    await stale;
    expect(page['messages']()).toEqual([row]);
    expect(page['retained'](row)).toBe(true);
  });

  it('does not queue an in-progress send after losing access or discard its draft', async () => {
    const { fixture, page, channels, secure, encrypt, send, clearDraft } = await setup();
    let finish!: (value: unknown) => void;
    encrypt.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    page['form'].controls.body.setValue('keep this draft');
    const pending = page.submit();
    expect(encrypt).toHaveBeenCalledOnce();
    channels.set([{ id: 'room', visibility: 'members', is_member: false } as ChannelOverview]);
    fixture.detectChanges();
    finish({ sealed: 'signed-ciphertext', paths: [], roster: {}, deadline: Date.now() + 60_000 });
    await pending;
    expect(secure.releaseUploads).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
    expect(clearDraft).not.toHaveBeenCalled();
    expect(await outboxFor('alice', 'room')).toEqual([]);
    expect(page['form'].controls.body.value).toBe('keep this draft');
  });

  it('withdraws private media rows and cancels pending actions on recipient removal', async () => {
    const { fixture, page, channels } = await setup();
    page['channel'].update((c) => ({ ...c!, visibility: 'members' }));
    const row = {
      id: 'private',
      kind: 'user',
      channel_id: 'room',
      created_at: new Date().toISOString(),
      payload: { sealed: 'media' },
    } as unknown as Message;
    page['messages'].set([row]);
    const active = page['messageGuard'](row);
    expect(active()).toBe(true);
    channels.set([{ id: 'room', visibility: 'members', is_member: false } as ChannelOverview]);
    fixture.detectChanges();
    expect(page['items']()).toEqual([]);
    expect(active()).toBe(false);
  });

  it('drops cached private history and detached excerpts when a member loses recipient access', async () => {
    const { fixture, page, chat } = await setup();
    page['channel'].update((c) => ({ ...c!, visibility: 'members' }));
    const row = {
      id: 'private',
      kind: 'user',
      body: 'Encrypted message',
      sender_id: 'alice',
      client_id: 'client',
      channel_id: 'room',
      created_at: new Date().toISOString(),
      payload: { sealed: 'old' },
    } as unknown as Message;
    chat.messageLifetimes.mockResolvedValue([row]);
    page['messages'].set([row]);
    page['pins'].set([row]);
    page['extraQuoted'].set(new Map([[row.id, row]]));
    fixture.detectChanges();
    await vi.waitFor(() => expect(page['quoteText'](row)).toBe('original'));
    chat.messageLifetimes.mockResolvedValue([]);
    await page['checkForClearedMessages']('room');
    fixture.detectChanges();
    expect(page['items']()).toEqual([]);
    expect(page['pins']()).toEqual([]);
    expect(page['extraQuoted']().size).toBe(0);
    expect(page['quoteText'](row)).not.toContain('original');
  });
  afterEach(() => vi.unstubAllGlobals());

  it('reads detached pins and quotes, drops stale previews on edits, deletion and key changes', async () => {
    const { fixture, page, secure } = await setup();
    const row = {
      id: 'pin',
      kind: 'user',
      body: 'Encrypted message',
      sender_id: 'alice',
      client_id: 'client',
      channel_id: 'room',
      created_at: '2026-01-01',
      updated_at: '2026-01-01',
      pinned_at: '2026-01-01',
      payload: { sealed: 'old' },
    } as unknown as Message;
    page['pins'].set([row]);
    page['extraQuoted'].set(new Map([[row.id, structuredClone(row)]]));
    fixture.detectChanges();
    await vi.waitFor(() => expect(page['pinText'](structuredClone(row))).toContain('original'));
    expect(page['quoteText'](page['extraQuoted']().get(row.id)!)).toBe('original');
    secure.open.mockResolvedValue({ text: 'changed', files: [] });
    const edited = { ...row, updated_at: '2026-01-02', payload: { sealed: 'edited', version: 1 } };
    page['upsert'](edited);
    expect(page['quoteText'](edited)).toBe('Encrypted message');
    fixture.detectChanges();
    await vi.waitFor(() =>
      expect(page['quoteText'](page['extraQuoted']().get(row.id)!)).toBe('changed'),
    );
    secure.revision.update((v) => v + 1);
    expect(page['quoteText'](edited)).toBe('Encrypted message');
    page['upsert']({ ...edited, deleted_at: '2026-01-03', updated_at: '2026-01-03' });
    expect(page['quoteText'](page['extraQuoted']().get(row.id)!)).toBe('Message deleted');
  });

  it('offers the earlier draft only in an empty composer and restores it on request', async () => {
    const { page, secure } = await setup();
    secure.hasLegacyDraft.mockReturnValue(true);
    const body = page['form'].controls.body;
    body.setValue('current draft');
    expect(page['showLegacyDraftRestore']()).toBe(false);
    await page['restoreLegacyDraft']();
    expect(secure.restoreLegacyDraft).not.toHaveBeenCalled();
    body.setValue('');
    expect(page['showLegacyDraftRestore']()).toBe(true);
    await page['restoreLegacyDraft']();
    expect(secure.restoreLegacyDraft).toHaveBeenCalledWith(
      'alice',
      'room',
      expect.any(Function),
      {},
    );
    expect(body.value).toBe('earlier draft');
  });

  it('refreshes keys once for a burst of messages from a newly enrolled sender', async () => {
    const { page, secure } = await setup();
    const inspect = vi.spyOn(secure, 'inspect');
    for (const id of ['one', 'two']) {
      page['upsert']({
        id,
        sender_id: 'bob',
        channel_id: 'room',
        kind: 'user',
        payload: { sealed: 'message' },
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      } as unknown as Message);
    }
    expect(inspect).toHaveBeenCalledOnce();
  });

  it('keeps unsent encrypted messages and the draft visible when clearing announcements', async () => {
    const { page, chat } = await setup();
    page['channel'].update((c) => ({ ...c!, kind: 'announcements' }));
    const sent = {
      id: 'sent',
      channel_id: 'room',
      kind: 'user',
      payload: { sealed: 'message' },
    } as unknown as Message;
    const queued = { ...sent, id: 'queued', pending: true };
    const failed = { ...sent, id: 'failed', failed: true };
    page['messages'].set([sent, queued, failed]);
    page['pins'].set([sent]);
    page['replyingTo'].set(sent);
    page['form'].controls.body.setValue('in progress');
    vi.spyOn(page['dialog'], 'open').mockReturnValue({ afterClosed: () => of(true) } as never);
    await page['clearChat']();
    expect(chat.clearChannel).toHaveBeenCalledWith('room', 'alice');
    expect(page['messages']()).toEqual([queued, failed]);
    expect(page['pins']()).toEqual([]);
    expect(page['replyingTo']()).toBeNull();
    expect(page['form'].controls.body.value).toBe('in progress');
  });

  it('removes confirmed posts even if a follow-up read fails, keeping later arrivals', async () => {
    const { page, chat } = await setup();
    page['channel'].update((c) => ({ ...c!, kind: 'announcements' }));
    const post = { id: 'old', channel_id: 'room' } as Message;
    const later = { ...post, id: 'later' };
    page['messages'].set([post]);
    vi.spyOn(page['dialog'], 'open').mockReturnValue({ afterClosed: () => of(true) } as never);
    chat.clearChannel.mockImplementationOnce(async () => {
      page['messages'].update((rows) => [...rows, later]);
      return 1;
    });
    chat.messageLifetimes.mockRejectedValue(new Error('offline'));
    await page['clearChat']();
    expect(page['messages']()).toEqual([later]);
    expect(chat.messageLifetimes).toHaveBeenCalledWith('room', 'alice', ['later']);
  });

  it('stops a pending clear or wallpaper confirmation if the account switches', async () => {
    const { page, chat, user } = await setup();
    page['channel'].update((c) => ({ ...c!, kind: 'announcements' }));
    vi.spyOn(page['dialog'], 'open').mockReturnValue({ afterClosed: () => of(true) } as never);
    const clear = page['clearChat']();
    const change = page['changeWallpaper'](new File(['test'], 'photo.jpg'));
    user.set({ id: 'bob' });
    await Promise.all([clear, change]);
    expect(chat.clearChannel).not.toHaveBeenCalled();
    expect(chat.setChannelWallpaper).not.toHaveBeenCalled();
  });

  it('prunes remotely cleared posts, quotes and pins but keeps queued and newly arrived work', async () => {
    const { page, chat } = await setup();
    page['channel'].update((c) => ({ ...c!, clears_each_turn: true }));
    const row = {
      id: 'old',
      channel_id: 'room',
      created_at: '2026-01-01T10:00:00Z',
      updated_at: '2026-01-01T10:00:00Z',
      kind: 'user',
      payload: { sealed: 'message' },
    } as unknown as Message;
    const quote = { ...row, id: 'quote' };
    const pin = { ...row, id: 'pin' };
    const queued = { ...row, id: 'queued', pending: true };
    page['messages'].set([row, queued]);
    page['pins'].set([pin]);
    page['extraQuoted'].set(new Map([[quote.id, quote]]));
    page['replyingTo'].set(quote);
    let finish!: (rows: Message[]) => void;
    chat.messageLifetimes.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));

    const checking = page['backfill']('room');
    expect(chat.messageLifetimes).toHaveBeenCalledWith('room', 'alice', ['old', 'pin', 'quote']);
    const arrived = { ...row, id: 'new', created_at: '2026-01-01T11:00:00Z' };
    page['upsert'](arrived);
    finish([]);
    await checking;

    expect(page['messages']()).toEqual([queued, arrived]);
    expect(page['pins']()).toEqual([]);
    expect(page['quoted']().has(quote.id)).toBe(false);
    expect(page['replyingTo']()).toBeNull();
    page['upsert'](row);
    expect(page['messages']()).toEqual([queued, arrived]);
  });

  it('ignores a clear check result from another account', async () => {
    const { page, chat, user } = await setup();
    page['channel'].update((c) => ({ ...c!, kind: 'announcements' }));
    const saved = { id: 'same-message' } as Message;
    page['messages'].set([saved]);
    let finish!: (rows: Message[]) => void;
    chat.messageLifetimes.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const checking = page['checkForClearedMessages']('room');
    user.set({ id: 'bob' });
    finish([]);
    await checking;
    expect(page['messages']()).toEqual([saved]);
  });

  it('probes just the oldest message in a long chat until a clear is detected', async () => {
    const { page, chat } = await setup();
    page['channel'].update((c) => ({ ...c!, clears_each_turn: true }));
    const rows = Array.from({ length: 60 }, (_, i) => ({
      id: 'm' + i,
      created_at: new Date(i * 1000).toISOString(),
    })) as Message[];
    page['messages'].set(rows);
    chat.messageLifetimes.mockResolvedValueOnce([rows[0]]);
    await page['checkForClearedMessages']('room');
    expect(chat.messageLifetimes.mock.calls).toEqual([['room', 'alice', [rows[0].id]]]);
    chat.messageLifetimes.mockResolvedValueOnce([]).mockResolvedValueOnce(rows.slice(50));
    await page['checkForClearedMessages']('room');
    expect(page['messages']()).toEqual(rows.slice(50));
  });

  it('rejects stale input before the account-change effect clears the form', async () => {
    const { page, user, send, encrypt, saveDraft } = await setup();
    page['form'].controls.body.setValue('Alice draft');
    page['saveDraft']();
    expect(saveDraft).toHaveBeenCalledWith('alice', 'room', 'Alice draft', {});
    user.set({ id: 'bob' });
    page['saveDraft']();
    await page.submit();
    expect(saveDraft).toHaveBeenCalledTimes(1);
    expect(encrypt).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(await outboxFor('bob', 'room')).toEqual([]);
  });

  it('finishes an accepted encrypted upload when its sender leaves the page', async () => {
    const { page, fixture, send, encrypt, clearDraft, chat } = await setup();
    chat.myGambleTurn.mockReturnValueOnce(new Promise(() => {}));
    const photo = {
      url: 'blob:preview',
      photo: { blob: new Blob(), width: 2, height: 2, ext: 'jpg' as const },
    };
    page['picked'].set([photo]);
    fixture.detectChanges();
    expect(chat.myGambleTurn).toHaveBeenCalledWith('room', 'alice');
    const submitted = page.submit();
    expect(encrypt.mock.calls[0][2]).toEqual([photo]);
    fixture.destroy();
    await submitted;
    expect(clearDraft).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        body: 'Encrypted message',
        photos: [],
        payload: expect.objectContaining({ sealed: 'signed-ciphertext' }),
      }),
      expect.any(Function),
    );
  });

  it('does not finish another account’s upload under the new session', async () => {
    const { page, user, send, encrypt } = await setup();
    page['picked'].set([
      { url: 'blob:preview', photo: { blob: new Blob(), width: 2, height: 2, ext: 'jpg' } },
    ]);
    const submitted = page.submit();
    user.set({ id: 'bob' });
    await submitted;
    expect(encrypt).toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('stores only ciphertext during an outage and retries the same envelope', async () => {
    const { page, send, encrypt, values } = await setup();
    page['setTimer'](60);
    page['form'].controls.body.setValue('do not leak');
    send.mockRejectedValueOnce({ code: 'PGRST202' });
    await page.submit();
    expect(page['messages']()[0].waiting).toBe(true);
    const queued = await outboxFor('alice', 'room');
    expect(queued[0].body).toBe('Encrypted message');
    expect(JSON.stringify(queued)).not.toContain('do not leak');
    expect(JSON.stringify([...values])).not.toContain('do not leak');
    page['resendWaiting']();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send.mock.calls[0][0].payload).toEqual(send.mock.calls[1][0].payload);
    expect(encrypt).toHaveBeenCalledTimes(1);
  });

  it('retires a lost acknowledgment after a channel clear without offering a resend', async () => {
    const { page, send, secure } = await setup();
    page['form'].controls.body.setValue('cleared announcement');
    send.mockRejectedValueOnce({ status: 504 }).mockRejectedValueOnce({ code: 'P7504' });
    await page.submit();
    expect(await outboxFor('alice', 'room')).toHaveLength(1);
    page['form'].controls.body.setValue('next draft');
    page['resendWaiting']();
    await vi.waitFor(() => expect(page['messages']()).toEqual([]));
    expect(await outboxFor('alice', 'room')).toEqual([]);
    expect(page['form'].controls.body.value).toBe('next draft');
    expect(secure.releaseUploads).toHaveBeenCalledOnce();
    await page['restoreOutbox'](page['channel']()!);
    page['resendWaiting']();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('keeps text and attachments for review if the roster changes while sending', async () => {
    const { page, send } = await setup();
    const photo = {
      url: 'blob:preview',
      photo: { blob: new Blob(), width: 2, height: 2, ext: 'jpg' as const },
    };
    page['picked'].set([photo]);
    page['form'].controls.body.setValue('please review');
    send.mockRejectedValueOnce({ code: 'P7502' });
    await page.submit();
    expect(page['form'].controls.body.value).toBe('please review');
    expect(page['picked']()).toEqual([photo]);
    expect(page['messages']()).toEqual([]);
    expect(await outboxFor('alice', 'room')).toEqual([]);
  });

  it('never retries a queued envelope after the server reports a roster change', async () => {
    const { page, send } = await setup();
    page['form'].controls.body.setValue('queued');
    send.mockRejectedValueOnce({ code: 'PGRST202' }).mockRejectedValueOnce({ code: 'P7502' });
    await page.submit();
    page['resendWaiting']();
    await vi.waitFor(() => expect(page['messages']()[0].recipientsChanged).toBe(true));
    page['messages'].set([]);
    await page['restoreOutbox'](page['channel']()!);
    page['resendWaiting']();
    expect(send).toHaveBeenCalledTimes(2);
    expect((await outboxFor('alice', 'room'))[0].blocked).toBe(true);
    await page['recoverFailed'](page['messages']()[0]);
    expect(page['form'].controls.body.value).toBe('queued');
    expect(send).toHaveBeenCalledTimes(2);
    await page.submit();
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls[2][0].client_id).not.toBe(send.mock.calls[0][0].client_id);
    expect(await outboxFor('alice', 'room')).toEqual([]);
  });

  it.each(['blocked', 'discarded'])(
    'honors a message %s in another tab before retry',
    async (state) => {
      const { page, send } = await setup();
      page['form'].controls.body.setValue('queued');
      send.mockRejectedValueOnce({ code: 'PGRST202' });
      await page.submit();
      const [queued] = await outboxFor('alice', 'room');
      if (state === 'blocked')
        await outboxAdd('alice', { ...queued, blocked: true, recipientsChanged: true });
      else await outboxRemove('alice', queued.client_id!);
      page['resendWaiting']();
      if (state === 'blocked')
        await vi.waitFor(() =>
          expect(page['messages']()[0]).toMatchObject({ failed: true, recipientsChanged: true }),
        );
      else await vi.waitFor(() => expect(page['messages']()).toEqual([]));
      expect(send).toHaveBeenCalledTimes(1);
    },
  );

  it('does not re-create a discarded message when a late retry fails', async () => {
    const { page, send } = await setup();
    page['form'].controls.body.setValue('queued');
    send.mockRejectedValueOnce({ code: 'PGRST202' });
    await page.submit();
    const [queued] = await outboxFor('alice', 'room');
    send.mockImplementationOnce(async () => {
      await outboxRemove('alice', queued.client_id!);
      throw { code: 'P7502' };
    });
    page['resendWaiting']();
    await vi.waitFor(() => expect(page['messages']()).toEqual([]));
    expect(await outboxFor('alice', 'room')).toEqual([]);
  });

  it.each([{ code: 'P7502' }, new ChatRetryExpired()])(
    'honors explicit refusal even when the device reports offline (%o)',
    async (error) => {
      const { page, send } = await setup();
      vi.stubGlobal('navigator', { onLine: false });
      page['form'].controls.body.setValue('review me');
      send.mockRejectedValueOnce(error);
      await page.submit();
      expect(page['form'].controls.body.value).toBe('review me');
      expect(await outboxFor('alice', 'room')).toEqual([]);
    },
  );

  it.each([false, true])(
    'clears the queue on server confirmation even after a lost response (older page: %s)',
    async (older) => {
      const { page, send } = await setup();
      page['form'].controls.body.setValue('already there');
      send.mockRejectedValueOnce({ code: 'PGRST202' });
      await page.submit();
      const [queued] = await outboxFor('alice', 'room');
      const saved = { ...queued, id: 'server-id' };
      if (older) {
        page['hasOlder'].set(true);
        page['messages'].update((list) => [
          { ...saved, id: 'newer', client_id: 'different', created_at: new Date().toISOString() },
          ...list,
        ]);
      }
      page['upsert'](saved);
      await vi.waitFor(async () => expect(await outboxFor('alice', 'room')).toEqual([]));
      expect(page['messages']().some((m) => m.pending || m.failed)).toBe(false);
      if (!older) expect(page['messages']()[0].id).toBe('server-id');
    },
  );

  it('removes a local failed copy when loading a confirmed reply in older history', async () => {
    const { page, send, chat } = await setup();
    page['form'].controls.body.setValue('possibly sent');
    send.mockRejectedValueOnce({ status: 504 }).mockRejectedValueOnce({ code: 'P7502' });
    await page.submit();
    page['resendWaiting']();
    await vi.waitFor(() => expect(page['messages']()[0].failed).toBe(true));
    const [queued] = await outboxFor('alice', 'room');
    const saved = { ...queued, id: 'server-id' };
    page['messages'].update((rows) => [{ ...saved, client_id: 'new', id: 'newer' }, ...rows]);
    chat.messages.mockResolvedValueOnce([saved]);
    await page.loadOlder();
    expect(page['messages']().map((m) => m.id)).toEqual(['server-id', 'newer']);
    await vi.waitFor(async () => expect(await outboxFor('alice', 'room')).toEqual([]));
  });

  it('checks for committed messages beyond the loaded page when a retry expires', async () => {
    const { page, send, chat } = await setup();
    page['form'].controls.body.setValue('sent');
    send.mockRejectedValueOnce({ code: 'PGRST202' }).mockRejectedValueOnce(new ChatRetryExpired());
    await page.submit();
    const [queued] = await outboxFor('alice', 'room');
    chat.byClientId.mockResolvedValueOnce({ ...queued, id: 'server-id' });
    page['resendWaiting']();
    await vi.waitFor(() => expect(page['messages']()[0].id).toBe('server-id'));
    expect(await outboxFor('alice', 'room')).toEqual([]);
  });

  it('retries a gateway timeout with the original client id and envelope', async () => {
    const { page, send } = await setup();
    page['form'].controls.body.setValue('only once');
    send.mockRejectedValueOnce({ status: 504 }).mockRejectedValueOnce({ status: 503 });
    await page.submit();
    expect(page['messages']()[0]?.waiting).toBe(true);
    page['resendWaiting']();
    await vi.waitFor(() => expect(page['messages']()[0]?.waiting).toBe(true));
    expect(send.mock.calls[0][0].client_id).toBe(send.mock.calls[1][0].client_id);
    expect(send.mock.calls[0][0].payload).toEqual(send.mock.calls[1][0].payload);
  });

  it('restores the original reply target for manual review', async () => {
    const { page, send, encrypt, chat } = await setup();
    page['form'].controls.body.setValue('yes');
    send.mockRejectedValueOnce({ code: 'PGRST202' }).mockRejectedValueOnce({ code: 'P7502' });
    page['replyingTo'].set({ id: 'target' } as Message);
    await page.submit();
    page['resendWaiting']();
    await vi.waitFor(() => expect(page['messages']()[0].failed).toBe(true));
    const target = { ...page['messages']()[0], id: 'target', failed: false, reply_to: null };
    chat.byIds.mockResolvedValue([target]);
    await page['recoverFailed'](page['messages']()[0]);
    expect(page['replyingTo']()?.id).toBe('target');
    await page.submit();
    expect(encrypt.mock.calls.at(-1)?.[0].reply_to).toBe('target');
  });

  it('warns about uncertain delivery if the retry expires and confirmation fails', async () => {
    const { page, send, chat } = await setup();
    page['form'].controls.body.setValue('possibly delivered');
    send.mockRejectedValueOnce({ status: 504 }).mockRejectedValueOnce(new ChatRetryExpired());
    chat.byClientId.mockRejectedValueOnce(new Error('offline'));
    await page.submit();
    page['resendWaiting']();
    await vi.waitFor(() => expect(page['messages']()[0].deliveryUnknown).toBe(true));
    expect((await outboxFor('alice', 'room'))[0]).toMatchObject({
      blocked: true,
      deliveryUnknown: true,
    });
  });

  it('restores a draft in the bubble without taking a share intended for the full page', async () => {
    const { page, take, chat } = await setup(true, true);
    expect(page['form'].controls.body.value).toBe('previous draft');
    expect(take).not.toHaveBeenCalled();
    const closed = vi.fn();
    page.closed.subscribe(closed);
    await page['markUnread']();
    expect(chat.markUnread).toHaveBeenCalledWith('room');
    expect(closed).toHaveBeenCalledOnce();
  });

  it('waits for draft restoration before appending shared text', async () => {
    const { page, saveDraft } = await setup(true);
    expect(page['form'].controls.body.value).toBe('previous draft shared link');
    expect(saveDraft).toHaveBeenCalledWith('alice', 'room', 'previous draft shared link', {});
  });

  it('saves the completed mention before submit', async () => {
    const { page, saveDraft } = await setup();
    const el = document.createElement('textarea');
    el.value = 'hi @Bo';
    Object.defineProperty(page, 'box', { value: () => ({ nativeElement: el }) });
    page['form'].controls.body.setValue(el.value);
    page['saveDraft']();
    page['pickMention']({ id: 'bob', name: 'Bob', avatarPath: null, avatarUrl: null });
    expect(saveDraft.mock.calls.at(-1)?.[2]).not.toBe('hi @Bo');
    expect(saveDraft.mock.calls.at(-1)?.[2]).toBe(page['form'].controls.body.value);
  });

  it('sends a throttled typing signal without the draft or recovery code', async () => {
    const { page, typing } = await setup();
    page['form'].controls.body.setValue('ggrestore1.private');
    page['onTyping']();
    expect(typing).not.toHaveBeenCalled();
    page['form'].controls.body.setValue('typing');
    page['onTyping']();
    page['onTyping']();
    expect(typing).toHaveBeenCalledExactlyOnceWith();
  });

  it.each([{ code: '42501' }, new ChatRetryExpired()])(
    'retains the editor on a refused first attempt (%o)',
    async (error) => {
      const { page, send, secure } = await setup();
      page['setTimer'](60);
      page['form'].controls.body.setValue('keep me');
      const photo = {
        url: 'blob:preview',
        photo: { blob: new Blob(), width: 2, height: 2, ext: 'jpg' as const },
      };
      page['picked'].set([photo]);
      send.mockRejectedValueOnce(error);
      await page.submit();
      expect(page['form'].controls.body.value).toBe('keep me');
      expect(page['picked']()).toEqual([photo]);
      expect(secure.restoreRefusedDraft).toHaveBeenCalledWith(
        'alice',
        'room',
        'encrypted-snapshot',
      );
      expect(page['messages']()).toEqual([]);
    },
  );

  it('starts the retry timer after upload and never extends it on retry', async () => {
    const { page, encrypt, send } = await setup();
    const start = Date.now();
    const afterUpload = start + 65000;
    page['setTimer'](60);
    page['form'].controls.body.setValue('slow');
    encrypt.mockResolvedValueOnce({
      sealed: 'cipher',
      paths: [],
      roster: {},
      deadline: afterUpload + 60000,
    });
    send.mockRejectedValueOnce({ code: 'PGRST202' });
    await page.submit();
    expect(encrypt.mock.calls[0][4]).toBe(60);
    expect(Date.parse(send.mock.calls[0][0].created_at)).toBe(afterUpload);
    page['resendWaiting']();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(Date.parse(send.mock.calls[1][0].expires_at)).toBe(afterUpload + 60000);
  });

  it('suppresses an older backfill after receiving a newer edit', async () => {
    const { page, send } = await setup();
    page['form'].controls.body.setValue('hello');
    send.mockRejectedValueOnce({ code: 'PGRST202' });
    await page.submit();
    const row = { ...page['messages']()[0], pending: false, waiting: false };
    page['upsert']({
      ...row,
      updated_at: '2026-01-02T00:00:00Z',
      deleted_at: '2026-01-02T00:00:00Z',
    });
    page['upsert']({ ...row, updated_at: '2026-01-01T00:00:00Z' });
    expect(page['messages']()[0].deleted_at).toBeTruthy();
  });

  it('cancels a cleared review without deleting the unsent original on a later send', async () => {
    const { page, send, saveDraft } = await setup();
    page['form'].controls.body.setValue('queued');
    send.mockRejectedValueOnce({ code: 'PGRST202' }).mockRejectedValueOnce({ code: 'P7502' });
    await page.submit();
    const originalSize = JSON.stringify(await outboxFor('alice', 'room')).length;
    page['resendWaiting']();
    await vi.waitFor(() => expect(page['messages']()[0].failed).toBe(true));
    expect(JSON.stringify(await outboxFor('alice', 'room')).length).toBeLessThanOrEqual(
      originalSize,
    );
    const failed = page['messages']()[0];
    await page['recoverFailed'](failed);
    page['form'].controls.body.setValue('edited');
    page['saveDraft']();
    expect(saveDraft).not.toHaveBeenCalled();
    page['form'].controls.body.setValue('');
    page['saveDraft']();
    expect(page['reviewed']()).toBeNull();
    page['form'].controls.body.setValue('unrelated');
    await page.submit();
    expect((await outboxFor('alice', 'room'))[0].client_id).toBe(failed.client_id);
  });

  it('keeps a late draft from another tab out of a photo under review', async () => {
    const { page, send, secure } = await setup();
    page['form'].controls.body.setValue('queued');
    send.mockRejectedValueOnce({ code: 'PGRST202' }).mockRejectedValueOnce({ code: 'P7502' });
    await page.submit();
    page['resendWaiting']();
    await vi.waitFor(() => expect(page['messages']()[0].failed).toBe(true));
    let resolveDraft!: (text: string) => void;
    const draft = new Promise<string>((resolve) => (resolveDraft = resolve));
    const read = vi
      .spyOn(secure, 'readComposerDraft')
      .mockReturnValue(draft.then((text) => ({ text })));
    const refresh = page['refreshKeys']();
    await vi.waitFor(() => expect(read).toHaveBeenCalled());
    secure.recover.mockResolvedValueOnce({
      text: '',
      media: [{ photo: { blob: new Blob(), width: 2, height: 2, ext: 'jpg' } }],
    });
    await page['recoverFailed'](page['messages']()[0]);
    resolveDraft('other draft');
    await refresh;
    expect(page['reviewed']()).toBeTruthy();
    expect(page['form'].controls.body.value).toBe('');
  });

  it('hides an open draft and drops previews on Forget even if the roster stalls', async () => {
    const { page, secure, fixture } = await setup();
    page['form'].controls.body.setValue('unlocked text');
    const revoke = vi.fn();
    vi.stubGlobal('URL', { revokeObjectURL: revoke });
    page['picked'].set([
      { url: 'blob:private', photo: { blob: new Blob(), width: 2, height: 2, ext: 'jpg' } },
    ]);
    secure.hasLocalKeys.mockResolvedValue(false);
    const inspect = vi.spyOn(secure, 'inspect').mockReturnValue(new Promise(() => {}));
    secure.revision.update((n) => n + 1);
    fixture.detectChanges();
    expect(page['keysReady']()).toBe(false);
    await vi.waitFor(() => expect(inspect).toHaveBeenCalledOnce());
    expect(page['form'].controls.body.value).toBe('');
    expect(page['picked']()).toEqual([]);
    expect(revoke).toHaveBeenCalledWith('blob:private');
    expect(secure.saveDraft).not.toHaveBeenCalled();
  });

  it('preserves ordinary edits when a peer verification refreshes the keys', async () => {
    const { page, secure, fixture } = await setup();
    page['form'].controls.body.setValue('unfinished');
    secure.verificationRevision.update((n) => n + 1);
    fixture.detectChanges();
    await vi.waitFor(() => expect(page['keysReady']()).toBe(true));
    expect(page['form'].controls.body.value).toBe('unfinished');
  });

  it('closes a recovered composer on key invalidation and keeps failed DMs reviewable', async () => {
    const { page, send, secure, fixture } = await setup();
    page['form'].controls.body.setValue('queued');
    send.mockRejectedValueOnce({ code: 'PGRST202' }).mockRejectedValueOnce({ code: 'P7502' });
    await page.submit();
    page['resendWaiting']();
    await vi.waitFor(() => expect(page['messages']()[0].failed).toBe(true));
    const failed = page['messages']()[0];
    await page['recoverFailed'](failed);
    expect(page['form'].controls.body.value).toBe('queued');
    page['form'].controls.body.setValue('editing after a failed send');
    secure.verificationRevision.update((n) => n + 1);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(page['form'].controls.body.value).toBe('editing after a failed send');
    expect(page['reviewed']()).toBe(failed);
    secure.revision.update((n) => n + 1);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(page['form'].controls.body.value).toBe('');
    expect(page['reviewed']()).toBeNull();
    page['channel'].set({ ...page['channel']()!, kind: 'direct' });
    page['messages'].set([
      { ...failed, created_at: new Date(Date.now() - 90000000).toISOString() },
    ]);
    expect(page['items']().some((i) => i.msg?.failed)).toBe(true);
  });

  it.each([false, true])(
    'releases the microphone on a key change (permission granted first: %s)',
    async (granted) => {
      const { page, secure, fixture, send } = await setup();
      const stop = vi.fn();
      let grant!: () => void;
      const stream = new Promise(
        (resolve) => (grant = () => resolve({ getTracks: () => [{ stop }] })),
      );
      vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => stream } });
      const record = vi.fn();
      vi.stubGlobal(
        'MediaRecorder',
        class {
          static isTypeSupported() {
            return true;
          }
          start = record;
          stop() {}
        },
      );
      const started = page['startVoice']();
      if (granted) {
        grant();
        await started;
        expect(page['voice'].active()).toBe(true);
      }
      secure.revision.update((n) => n + 1);
      fixture.detectChanges();
      if (!granted) grant();
      await started;
      expect(page['voice'].active()).toBe(false);
      expect(stop).toHaveBeenCalledOnce();
      expect(record).toHaveBeenCalledTimes(granted ? 1 : 0);
      expect(send).not.toHaveBeenCalled();
    },
  );

  it('releases the recording UI if the browser stops the microphone', async () => {
    const { page, send } = await setup();
    const stop = vi.fn();
    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop }] }) },
    });
    let ended!: () => void;
    vi.stubGlobal(
      'MediaRecorder',
      class {
        static isTypeSupported() {
          return true;
        }
        onstop = () => {};
        start() {
          ended = () => this.onstop();
        }
      },
    );
    await page['startVoice']();
    expect(page['voice'].active()).toBe(true);
    ended();
    expect(stop).toHaveBeenCalledOnce();
    expect(page['voice'].active()).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps a disconnected message in the editor when the outbox is full', async () => {
    const { page, send, clearDraft } = await setup();
    vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new DOMException('Storage quota exceeded', 'QuotaExceededError');
    });
    page['form'].controls.body.setValue('keep me');
    send.mockRejectedValueOnce({ code: 'PGRST202' });
    await page.submit();
    expect(clearDraft).not.toHaveBeenCalled();
    expect(page['form'].controls.body.value).toBe('keep me');
  });

  it('keeps unsent text in the composer when encryption fails', async () => {
    const { page, send, encrypt } = await setup();
    page['form'].controls.body.setValue('private');
    encrypt.mockRejectedValueOnce(new Error('missing key'));
    await page.submit();
    expect(send).not.toHaveBeenCalled();
    expect(page['form'].controls.body.value).toBe('private');
    expect(await outboxFor('alice', 'room')).toEqual([]);
  });

  it('reserves the composer while opening, then retries a real setup failure without another dialog', async () => {
    const { fixture, page, secure } = await setup();
    const inspect = vi.spyOn(secure, 'inspect').mockRejectedValueOnce(new Error('offline'));
    const dialog = vi.spyOn(page['dialog'], 'open');
    page['status'].set(null);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      fixture.detectChanges();
      expect(page['showKeyWarning']()).toBe(false);
      expect(page['slowCheck']()).toBe(false);
      await vi.advanceTimersByTimeAsync(601);
      expect(page['slowCheck']()).toBe(true);
      await page['refreshKeys']();
      expect(page['showKeyWarning']()).toBe(true);
      expect(page['keyLabel']()).toContain('Retry');
      await page['resolveNotice']();
      expect(page['keysReady']()).toBe(true);
      expect(inspect).toHaveBeenCalledTimes(2);
      expect(dialog).not.toHaveBeenCalled();
    } finally {
      fixture.destroy();
      vi.useRealTimers();
    }
  });

  it('rechecks a waiting direct chat promptly without polling a ready chat or opening a dialog', async () => {
    const { fixture, page, secure } = await setup();
    const missing = { user: 'bob', fingerprint: null, verified: false, changed: false };
    const waiting = { ...page['status']()!, peers: [missing] };
    const ready = { ...waiting, peers: [{ ...missing, fingerprint: 'new' }] };
    const inspect = vi
      .spyOn(secure, 'inspect')
      .mockResolvedValueOnce(waiting as unknown as Awaited<ReturnType<typeof secure.inspect>>)
      .mockResolvedValue(ready as unknown as Awaited<ReturnType<typeof secure.inspect>>);
    const dialog = vi.spyOn(page['dialog'], 'open');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      page['pageVisible'].set(true);
      page['channel'].update((c) => ({ ...c!, kind: 'direct' }));
      page['status'].set(waiting);
      fixture.detectChanges();
      expect(page['keyLabel']()).toContain('open GangGang');
      await vi.advanceTimersByTimeAsync(2000);
      expect(inspect).toHaveBeenCalledOnce();
      await page['resolveNotice']();
      fixture.detectChanges();
      expect(page['keysReady']()).toBe(true);
      await vi.advanceTimersByTimeAsync(15000);
      expect(inspect).toHaveBeenCalledTimes(2);
      expect(dialog).not.toHaveBeenCalled();
    } finally {
      fixture.destroy();
      vi.useRealTimers();
    }
  });

  it.each([false, true])(
    'remembers a successful ordinary group confirmation for the identical audience only (partial %s)',
    async (partial) => {
      const { page, send } = await setup();
      const missed = {
        user: 'bob',
        fingerprint: partial ? 'key' : null,
        verified: false,
        changed: false,
        needsDevice: partial,
      };
      const ready = { user: 'carol', fingerprint: 'key', verified: false, changed: false };
      const status = { ...page['status']()!, peers: partial ? [missed, ready] : [missed] };
      page['applyStatus'](status);
      const ask = vi
        .spyOn(page['dialog'], 'open')
        .mockReturnValue({ afterClosed: () => of(true) } as never);
      async function post() {
        page['form'].controls.body.setValue('hello');
        await page.submit();
      }
      await post();
      page['applyStatus']({ ...status, peers: status.peers.map((peer) => ({ ...peer })) });
      await post();
      expect(ask).toHaveBeenCalledOnce();
      expect(send).toHaveBeenCalledTimes(2);
      expect(page['showKeyWarning']()).toBe(true);
      expect(page['keyLabel']()).toContain(partial ? 'can’t read' : 'Only you can read');
      page['setTimer'](60);
      await post();
      expect(ask).toHaveBeenCalledTimes(2);
      page['setTimer'](null);
      page['applyStatus']({
        ...status,
        peers: status.peers.map((peer) => (peer === missed ? { ...peer, user: 'dan' } : peer)),
      });
      await post();
      expect(ask).toHaveBeenCalledTimes(3);
      page['applyStatus']({ ...status, peers: [{ ...ready, changed: true }] });
      await post();
      expect(send).toHaveBeenCalledTimes(4);
      expect(page['keysReady']()).toBe(false);
      expect(page['keyLabel']()).toContain('Verify');
      page['applyStatus'](status);
      await post();
      expect(ask).toHaveBeenCalledTimes(4);
      page['reset']();
      expect(page['acknowledged']).toBeNull();
    },
  );

  it('keeps asking after cancellation or refusal, and never substitutes a broader roster for an existing draft', async () => {
    const { page, send, encrypt, secure } = await setup();
    const missing = { user: 'bob', fingerprint: null, verified: false, changed: false };
    const status = { ...page['status']()!, peers: [missing] };
    page['applyStatus'](status);
    const ask = vi
      .spyOn(page['dialog'], 'open')
      .mockReturnValue({ afterClosed: () => of(false) } as never);
    page['form'].controls.body.setValue('private');
    await page.submit();
    expect(encrypt).not.toHaveBeenCalled();
    ask.mockReturnValueOnce({ afterClosed: () => of(true) } as never);
    send.mockRejectedValueOnce({ code: '42501' });
    await page.submit();
    await page.submit();
    expect(ask).toHaveBeenCalledTimes(3);
    const joined = { ...status, peers: [{ ...missing, fingerprint: 'bob-key' }] };
    const inspect = vi
      .spyOn(secure, 'inspect')
      .mockResolvedValue(joined as unknown as Awaited<ReturnType<typeof secure.inspect>>);
    page['chat'].settingsChanges.next('other');
    expect(inspect).not.toHaveBeenCalled();
    page['chat'].settingsChanges.next('room');
    await vi.waitFor(() => expect(page['status']()).toBe(joined));
    await page.submit();
    expect(ask).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        data: expect.objectContaining({ title: 'More people can read this draft' }),
      }),
    );
    expect(send).toHaveBeenCalledOnce();
    expect(page['form'].controls.body.value).toBe('private');
  });

  it.each(['send', 'schedule', 'media'] as const)(
    'checks a wider audience after a failed key refresh before %s',
    async (operation) => {
      const { page, secure, encrypt } = await setup();
      const before = page['status']()!;
      const after = {
        ...before,
        peers: [{ user: 'bob', fingerprint: 'bob-key', changed: false, verified: false }],
      };
      if (operation === 'media')
        page['picked'].set([
          { url: 'blob:example', photo: { blob: new Blob(), width: 2, height: 2, ext: 'jpg' } },
        ]);
      else page['form'].controls.body.setValue('private');
      vi.spyOn(secure, 'inspect')
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce(after as unknown as Awaited<ReturnType<typeof secure.inspect>>);
      await page['refreshKeys']();
      expect(page['status']()).toBeNull();
      await page['refreshKeys']();
      expect(page['status']()).toBe(after);
      const ask = vi
        .spyOn(page['dialog'], 'open')
        .mockReturnValue({ afterClosed: () => of(false) } as never);
      if (operation === 'schedule') await page['openScheduled'](false);
      else await page.submit();
      expect(ask).toHaveBeenCalledOnce();
      expect(ask).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          data: expect.objectContaining({ title: 'More people can read this draft' }),
        }),
      );
      expect(encrypt).not.toHaveBeenCalled();
      expect(
        operation === 'media' ? page['picked']().length : page['form'].controls.body.value,
      ).toBe(operation === 'media' ? 1 : 'private');
    },
  );

  it.each(['send', 'schedule', 'unchanged'] as const)(
    'restores a saved group audience after leaving the room before %s',
    async (operation) => {
      const { page, fixture, secure, saveDraft, encrypt } = await setup();
      const bob = { user: 'bob', fingerprint: 'bob-key', changed: false, verified: false };
      const carol = { user: 'carol', fingerprint: 'carol-key', changed: false, verified: false };
      const before = { ...page['status']()!, peers: [bob, { ...carol, needsDevice: true }] };
      page['applyStatus'](before);
      page['form'].controls.body.setValue('saved for Bob');
      page['saveDraft']();
      expect(saveDraft).toHaveBeenCalledWith('alice', 'room', 'saved for Bob', { bob: 'bob-key' });
      const [, , text, readers] = saveDraft.mock.calls[0];
      fixture.destroy();
      vi.spyOn(secure, 'readComposerDraft').mockResolvedValue({ text, readers });
      vi.spyOn(secure, 'inspect').mockResolvedValue({
        ...before,
        peers: operation === 'unchanged' ? [bob] : [bob, carol],
      } as unknown as Awaited<ReturnType<typeof secure.inspect>>);
      const second = TestBed.createComponent(ChannelPage);
      second.componentRef.setInput('slug', 'general');
      second.detectChanges();
      await second.whenStable();
      const opened = second.componentInstance;
      await vi.waitFor(() => expect(opened['form'].controls.body.value).toBe(text));
      const ask = vi
        .spyOn(opened['dialog'], 'open')
        .mockReturnValue({ afterClosed: () => of(false) } as never);
      opened['form'].controls.body.setValue('saved for Bob!');
      opened['saveDraft']();
      expect(saveDraft.mock.calls.at(-1)?.[3]).toEqual({ bob: 'bob-key' });
      if (operation === 'schedule') await opened['openScheduled'](false);
      else await opened.submit();
      if (operation === 'unchanged') {
        expect(ask).not.toHaveBeenCalled();
        expect(encrypt).toHaveBeenCalledOnce();
      } else {
        expect(ask).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({
            data: expect.objectContaining({ title: 'More people can read this draft' }),
          }),
        );
        expect(encrypt).not.toHaveBeenCalled();
        expect(opened['form'].controls.body.value).toBe('saved for Bob!');
      }
    },
  );

  it('marks a compact unencrypted run and its endpoint without repeating encryption labels', async () => {
    const { page } = await setup();
    const base = {
      channel_id: 'room',
      kind: 'user',
      sender_id: 'bob',
      created_at: new Date().toISOString(),
      body: 'Earlier',
    } as Message;
    const sealed = { ...base, payload: { sealed: 'message' } };
    page['messages'].set([
      { ...base, id: 'a' },
      { ...base, id: 'b' },
      { ...sealed, id: 'c' },
      { ...sealed, id: 'd' },
    ]);
    const rows = page['items']().filter((item) => item.type === 'message');
    expect(rows.map((item) => item.grouped)).toEqual([false, true, false, true]);
    expect(rows.filter((item) => item.encryptionBoundary).map((item) => item.msg?.id)).toEqual([
      'c',
    ]);
  });

  it('shows a quiet notice when the last other member leaves a writable group, without a send prompt', async () => {
    const { page, send, channels } = await setup();
    const status = page['status']()!;
    const dialog = vi.spyOn(page['dialog'], 'open');
    const peer = { user: 'bob', fingerprint: 'key', verified: false, changed: false };
    page['applyStatus']({ ...status, peers: [peer] });
    expect(page['soloChat']()).toBe(false);
    page['applyStatus'](status);
    expect(page['soloChat']()).toBe(true);
    expect(page['showKeyWarning']()).toBe(false);
    page['form'].controls.body.setValue('a note');
    await page.submit();
    expect(send).toHaveBeenCalledOnce();
    expect(dialog).not.toHaveBeenCalled();
    page['applyStatus']({ ...status, peers: [{ ...peer, fingerprint: null }] });
    expect(page['soloChat']()).toBe(false);
    expect(page['showKeyWarning']()).toBe(true);
    page['applyStatus']({ ...status, unlocked: false });
    expect(page['soloChat']()).toBe(false);
    page['applyStatus'](status);
    page['channel'].update((c) => ({ ...c!, kind: 'direct' }));
    expect(page['soloChat']()).toBe(false);
    page['channel'].update((c) => ({ ...c!, kind: 'public', is_archived: true }));
    expect(page['soloChat']()).toBe(false);
    channels.set([
      { id: 'room', kind: 'public', visibility: 'members', is_member: false } as ChannelOverview,
    ]);
    expect(page['soloChat']()).toBe(false);
  });

  it('only shows a warning when a group member cannot receive', async () => {
    const { page, send } = await setup();
    const status = page['status']()!;
    const peers = [
      { user: 'bob', fingerprint: 'key', verified: false, changed: false },
      { user: 'carol', fingerprint: null, verified: false, changed: false },
    ];
    page['status'].set({ ...status, peers });
    expect(page['keysReady']()).toBe(true);
    expect(page['keyLabel']()).toContain('1 member can’t read');
    expect(page['keyLabel']()).not.toContain('unverified');
    expect(page['showKeyWarning']()).toBe(true);
    page['form'].controls.body.setValue('group');
    await page.submit();
    expect(send).toHaveBeenCalledOnce();
    page['status'].set({ ...status, peers: [{ ...peers[0], changed: true }] });
    expect(page['keysReady']()).toBe(false);
  });

  it.each([false, true])(
    'checks who can read a self-only send after a refresh (new key %s)',
    async (joined) => {
      const { page, send, encrypt } = await setup();
      const missing = { user: 'bob', fingerprint: null, verified: false, changed: false };
      const approved = { ...page['status']()!, peers: [missing] };
      page['status'].set(approved);
      page['form'].controls.body.setValue('just me');
      vi.spyOn(page['dialog'], 'open').mockReturnValue({ afterClosed: () => of(true) } as never);
      const sending = page.submit();
      expect(page['dialog'].open).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          data: expect.objectContaining({
            confirmLabel: 'Post to group',
            message: expect.stringContaining('may get an alert'),
          }),
        }),
      );
      page['status'].set({
        ...approved,
        peers: [{ ...missing, fingerprint: joined ? 'new' : null }],
      });
      await sending;
      if (joined) {
        expect(encrypt).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
        expect(page['form'].controls.body.value).toBe('just me');
      } else {
        expect(encrypt.mock.calls[0][5]).toBe(approved);
        expect(send).toHaveBeenCalledOnce();
      }
    },
  );

  it('starts encryption on entry and keeps the editor usable before recovery acknowledgment', async () => {
    const { page, secure } = await setup();
    expect(secure.ensureChatKey).toHaveBeenCalledWith('alice');
    page['status'].update((s) => ({ ...s!, recoveryPending: true }));
    expect(page['keysReady']()).toBe(true);
    page['form'].controls.body.setValue('hello');
    expect(page['canSubmit']()).toBe(true);
  });

  it('refreshes a waiting direct chat when a peer sets up on reconnect', async () => {
    const { page, secure } = await setup();
    page['channel'].update((c) => ({ ...c!, kind: 'direct' }));
    const status = page['status']()!;
    const missing = { user: 'bob', fingerprint: null, verified: false, changed: false };
    page['status'].set({ ...status, peers: [missing] });
    vi.spyOn(secure, 'inspect').mockResolvedValueOnce({
      ...status,
      peers: [{ ...missing, fingerprint: 'key' }],
    } as unknown as Awaited<ReturnType<typeof secure.inspect>>);
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(page['keysReady']()).toBe(true));
  });

  it('retries interrupted first registration in place when the connection returns', async () => {
    const { page, secure } = await setup();
    secure.ensureChatKey.mockClear();
    page['status'].update((s) => ({
      ...s!,
      registered: true,
      unlocked: false,
      setupPending: true,
    }));
    expect(page['keyLabel']()).toContain('Retry');
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(page['keysReady']()).toBe(true));
    expect(secure.ensureChatKey).toHaveBeenCalledWith('alice');
  });

  it('preserves the offline group composer while some members have no key', async () => {
    const { page, secure } = await setup();
    const inspect = vi.spyOn(secure, 'inspect').mockRejectedValue(new Error('offline'));
    page['status'].update((s) => ({
      ...s!,
      peers: [{ user: 'bob', fingerprint: null, verified: false, changed: false }],
    }));
    page['form'].controls.body.setValue('offline');
    page['refreshMissingKeys']();
    expect(inspect).toHaveBeenCalledOnce();
    await Promise.resolve();
    expect(page['keysReady']()).toBe(true);
    expect(page['form'].controls.body.value).toBe('offline');
  });

  it('picks up a first-time group member automatically without replacing a draft', async () => {
    const { page, secure } = await setup();
    const status = page['status']()!;
    const missing = { user: 'bob', fingerprint: null, verified: false, changed: false };
    page['status'].set({ ...status, peers: [missing] });
    page['form'].controls.body.setValue('still typing');
    vi.spyOn(secure, 'inspect').mockResolvedValueOnce({
      ...status,
      peers: [{ ...missing, fingerprint: 'new' }],
    } as unknown as Awaited<ReturnType<typeof secure.inspect>>);
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(page['showKeyWarning']()).toBe(false));
    expect(page['form'].controls.body.value).toBe('still typing');
  });

  it.each(['gift', 'hidden'] as const)(
    'sends a %s photo through encryption and keeps hidden captions out of the outbox',
    async (mode) => {
      const { page, encrypt, send, clearDraft } = await setup();
      const picked = [
        {
          url: 'blob:example',
          photo: { blob: new Blob(), width: 2, height: 2, ext: 'jpg' as const },
        },
      ];
      page['picked'].set(picked);
      page['toggleWrap'](mode);
      page['form'].controls.body.setValue('a caption');
      await page.submit();
      expect(encrypt.mock.calls[0][1]).toBe(mode === 'hidden' ? '' : 'a caption');
      expect(encrypt.mock.calls[0][2]).toBe(picked);
      expect(send.mock.calls[0][0]).toMatchObject({
        body: 'Encrypted message',
        photos: [],
        gift: mode === 'gift',
        view_once: mode === 'hidden',
      });
      expect(JSON.stringify(send.mock.calls)).not.toContain('a caption');
      expect(page['form'].controls.body.value).toBe(mode === 'hidden' ? 'a caption' : '');
      if (mode === 'hidden') expect(clearDraft).not.toHaveBeenCalled();
      expect(page['wrapMode']()).toBe('none');
    },
  );

  it.each([false, true])(
    'keeps captions out of a gamble, including when a member rule applies (%s)',
    async (required) => {
      const { page, chat, send, encrypt, clearDraft } = await setup();
      const question = { question: 'Choose one', option_a: 'A', option_b: 'B' };
      const game = { ...question, correct: 1 as const };
      const ask = vi
        .spyOn(page['dialog'], 'open')
        .mockReturnValue({ afterClosed: () => of(game) } as never);
      page['form'].controls.body.setValue('next message');
      page['picked'].set([
        { url: 'blob:example', photo: { blob: new Blob(), width: 2, height: 2, ext: 'jpg' } },
      ]);
      if (required) {
        chat.myGambleTurn.mockResolvedValue(question);
        await page['checkPhotoRule']();
        page['setTimer'](60);
        await page.submit();
        expect(ask).not.toHaveBeenCalled();
        expect(encrypt).not.toHaveBeenCalled();
        expect(page['timer']()).toBe(60);
        expect(page['picked']()).toHaveLength(1);
        expect(page['notify'].error).toHaveBeenCalledWith(
          null,
          expect.stringContaining('Turn off the self-destruct timer'),
        );
        page['setTimer'](null);
      } else page['toggleWrap']('gamble');
      await page.submit();
      expect(ask).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          data: expect.objectContaining({ mode: required ? 'answer' : 'create' }),
        }),
      );
      expect(encrypt.mock.calls[0][1]).toBe('');
      expect(encrypt.mock.calls[0][6]).toMatchObject({ gamble: game });
      expect(send.mock.calls[0][0]).toMatchObject({
        gift: true,
        photos: [],
        view_once: false,
        body: 'Encrypted message',
      });
      expect(page['form'].controls.body.value).toBe('next message');
      expect(clearDraft).not.toHaveBeenCalled();
    },
  );

  it('leaves a refused photo available for the latest question and honors cancellation', async () => {
    const { page, chat, send } = await setup();
    page['form'].controls.body.setValue('still here');
    page['picked'].set([
      { url: 'blob:example', photo: { blob: new Blob(), width: 2, height: 2, ext: 'jpg' } },
    ]);
    const question = { question: 'Choose one', option_a: 'A', option_b: 'B' };
    send.mockRejectedValueOnce({ code: 'P7601' });
    chat.myGambleTurn.mockResolvedValue(question);
    await page.submit();
    const ask = vi
      .spyOn(page['dialog'], 'open')
      .mockReturnValue({ afterClosed: () => of(null) } as never);
    await page.submit();
    expect(ask).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ data: { mode: 'answer', preset: question } }),
    );
    expect(send).toHaveBeenCalledOnce();
    expect(page['picked']()).toHaveLength(1);
    expect(page['form'].controls.body.value).toBe('still here');
  });

  it('checks the envelope without fetching a gamble until a free opening is authorized', async () => {
    const { page, chat, secure } = await setup();
    const row = {
      id: 'gift',
      channel_id: 'room',
      client_id: 'client',
      kind: 'user',
      sender_id: 'bob',
      created_at: new Date().toISOString(),
      gift: true,
      payload: { sealed: 'sealed', paths: ['secret'] },
    } as unknown as Message;
    page['messages'].set([row]);
    chat.gambles.mockResolvedValue(
      new Map([
        [
          row.id,
          { message_id: row.id, created_by: 'bob', question: 'Pick', option_a: 'A', option_b: 'B' },
        ],
      ]),
    );
    const bet = vi
      .spyOn(page['dialog'], 'open')
      .mockReturnValue({ afterClosed: () => of('free') } as never);
    secure.open
      .mockRejectedValueOnce(new Error('not shared'))
      .mockResolvedValueOnce({ text: '', files: [{ path: 'wrong', mime: 'image/jpeg' }] });
    await page['unwrap'](row);
    await page['unwrap'](row);
    expect(bet).not.toHaveBeenCalled();
    expect(page['giftOpened'](row)).toBe(false);
    secure.open.mockResolvedValue({ text: '', files: [{ path: 'secret', mime: 'image/jpeg' }] });
    chat.openGambleFree.mockRejectedValueOnce(new Error('not allowed'));
    await page['unwrap'](row);
    expect(bet).toHaveBeenCalledOnce();
    expect(page['giftOpened'](row)).toBe(false);
    expect(chat.openGambleFree).toHaveBeenCalledWith(row.id, 'alice');
    await page['unwrap'](row);
    expect(page['giftOpened'](row)).toBe(true);
    expect(secure.download).not.toHaveBeenCalled();
  });

  it('keeps unpaid photos locked after conversion and recognizes previously recorded free openings', async () => {
    const { page, chat, secure } = await setup();
    const row = {
      id: 'gift',
      channel_id: 'room',
      client_id: 'client',
      kind: 'user',
      sender_id: 'bob',
      created_at: new Date().toISOString(),
      gift: true,
      payload: { sealed: 'sealed' },
    } as unknown as Message;
    page['messages'].set([row]);
    page['unwrapped'].set(new Set([row.id]));
    chat.gambles.mockResolvedValue(
      new Map([
        [
          row.id,
          { message_id: row.id, created_by: 'bob', question: 'Pick', option_a: 'A', option_b: 'B' },
        ],
      ]),
    );
    await page['loadGambles']([row.id]);
    expect(page['giftOpened'](row)).toBe(false);
    const dialog = vi.spyOn(page['dialog'], 'open');
    await page['forward'](row);
    expect(dialog).not.toHaveBeenCalled();
    chat.myFreeOpens.mockResolvedValue(new Set([row.id]));
    await page['loadGambles']([row.id]);
    expect(page['giftOpened'](row)).toBe(true);
    expect(secure.download).not.toHaveBeenCalled();
    expect(chat.openGambleFree).not.toHaveBeenCalled();
  });

  it('preserves the photo, caption and timer when a view-once send conflicts with the timer', async () => {
    const { page, encrypt, send } = await setup();
    page['picked'].set([
      { url: 'blob:example', photo: { blob: new Blob(), width: 2, height: 2, ext: 'jpg' } },
    ]);
    page['form'].controls.body.setValue('keep this caption');
    page['setTimer'](60);
    page['toggleWrap']('hidden');
    await page.submit();
    expect(page['notify'].error).toHaveBeenCalledWith(
      null,
      expect.stringContaining('Turn off the self-destruct timer'),
    );
    expect(page['form'].controls.body.value).toBe('keep this caption');
    expect(page['timer']()).toBe(60);
    expect(page['wrapMode']()).toBe('hidden');
    expect(page['picked']()).toHaveLength(1);
    expect(encrypt).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('requires an enrolled peer in direct messages', async () => {
    const { page, send } = await setup();
    page['channel'].update((c) => ({ ...c!, kind: 'direct' }));
    const status = page['status']()!;
    const missing = { user: 'bob', fingerprint: null, verified: false, changed: false };
    page['status'].set({ ...status, peers: [missing] });
    expect(page['keysReady']()).toBe(false);
    page['form'].controls.body.setValue('direct');
    await page.submit();
    expect(send).not.toHaveBeenCalled();
    page['status'].set({ ...status, peers: [{ ...missing, fingerprint: 'key' }] });
    expect(page['keysReady']()).toBe(true);
  });

  it('blocks unavailable keys, recovery codes and legacy queued plaintext', async () => {
    const { page, send, encrypt, values } = await setup();
    page['form'].controls.body.setValue('ggrestore1.' + 'a'.repeat(43));
    await page.submit();
    page['status'].set(null);
    page['form'].controls.body.setValue('hello');
    await page.submit();
    values.set(
      'gg-outbox',
      JSON.stringify([
        {
          channel_id: 'room',
          client_id: 'old',
          sender_id: 'alice',
          created_at: new Date().toISOString(),
          body: 'old plaintext',
        },
      ]),
    );
    await page['restoreOutbox'](page['channel']()!);
    expect(encrypt).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
});
describe('queued message recovery across tabs', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('keeps only the durable copy on a temporary queue read failure before dispatch', async () => {
    const { page, send, secure } = await setup();
    page['form'].controls.body.setValue('send once');
    secure.clearSubmittedDraft.mockImplementationOnce(async () => {
      vi.spyOn(indexedDB, 'open').mockImplementationOnce(() => {
        throw new Error('unavailable');
      });
    });
    await page.submit();
    expect(page['form'].controls.body.value).toBe('');
    expect(send).not.toHaveBeenCalled();
    const [queued] = await outboxFor('alice', 'room');
    expect(page['messages']()[0]).toMatchObject({ waiting: true, client_id: queued.client_id });
    page['resendWaiting']();
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(send.mock.calls[0][0].client_id).toBe(queued.client_id);
  });

  it('does not retry a refused send when the next queue read fails', async () => {
    const { page, send } = await setup();
    page['form'].controls.body.setValue('review');
    send.mockRejectedValueOnce({ status: 504 });
    await page.submit();
    send.mockImplementationOnce(async () => {
      vi.spyOn(indexedDB, 'open').mockImplementationOnce(() => {
        throw new Error('unavailable');
      });
      throw { code: 'P7502' };
    });
    page['resendWaiting']();
    await vi.waitFor(() => expect(page['messages']()[0].failed).toBe(true));
    expect((await outboxFor('alice', 'room'))[0].blocked).toBe(true);
    page['resendWaiting']();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('respects removal during draft cleanup before the first dispatch', async () => {
    const { page, send, secure } = await setup();
    page['form'].controls.body.setValue('discarded');
    secure.clearSubmittedDraft.mockImplementationOnce(async () => {
      const [queued] = await outboxFor('alice', 'room');
      await outboxRemove('alice', queued.client_id!);
    });
    await page.submit();
    expect(secure.clearSubmittedDraft).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
    expect(page['messages']()).toEqual([]);
    expect(await outboxFor('alice', 'room')).toEqual([]);
  });
  it('keeps only the replacement across a reload during a manual resend', async () => {
    const { page, send, fixture } = await setup();
    page['form'].controls.body.setValue('queued');
    send.mockRejectedValueOnce({ status: 504 }).mockRejectedValueOnce({ code: 'P7502' });
    await page.submit();
    page['resendWaiting']();
    await vi.waitFor(() => expect(page['messages']()[0].failed).toBe(true));
    const old = page['messages']()[0];
    await page['recoverFailed'](old);
    send.mockImplementationOnce(() => new Promise(() => {}));
    void page.submit();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    fixture.destroy();
    const queued = await outboxFor('alice', 'room');
    expect(queued).toHaveLength(1);
    expect(queued[0].client_id).not.toBe(old.client_id);
    expect(queued[0].blocked).toBe(false);
  });

  it('keeps the edited replacement reviewable after a new refusal', async () => {
    const { page, send } = await setup();
    page['form'].controls.body.setValue('queued');
    send.mockRejectedValueOnce({ status: 504 }).mockRejectedValueOnce({ code: 'P7502' });
    await page.submit();
    page['resendWaiting']();
    await vi.waitFor(() => expect(page['messages']()[0].failed).toBe(true));
    const old = page['messages']()[0];
    await page['recoverFailed'](old);
    page['form'].controls.body.setValue('edited');
    send.mockRejectedValueOnce({ code: 'P7502' });
    await page.submit();
    expect(page['form'].controls.body.value).toBe('edited');
    const replacement = page['messages']()[0];
    expect(replacement.client_id).not.toBe(old.client_id);
    expect(page['reviewed']()).toBe(replacement);
    expect((await outboxFor('alice', 'room')).map((item) => item.client_id)).toEqual([
      replacement.client_id,
    ]);
  });
  it('does not send an already reviewed and resent copy from a second tab', async () => {
    const { page, send } = await setup();
    page['form'].controls.body.setValue('queued');
    send.mockRejectedValueOnce({ status: 504 }).mockRejectedValueOnce({ code: 'P7502' });
    await page.submit();
    page['resendWaiting']();
    await vi.waitFor(() => expect(page['messages']()[0].failed).toBe(true));
    const failed = page['messages']()[0];
    await page['recoverFailed'](failed);
    expect(page['reviewed']()).toBeTruthy();
    // Other tab resent this same failed item and removed it from the outbox.
    await outboxRemove('alice', failed.client_id!);
    await page.submit();
    expect(send).toHaveBeenCalledTimes(2);
  });
  it('does not recreate a removed item after the first send fails late on a closed page', async () => {
    const { page, send, fixture } = await setup();
    page['form'].controls.body.setValue('queued');
    send.mockImplementationOnce(async (row) => {
      fixture.destroy();
      // Another tab restored, received a rejection, and discarded the message.
      await outboxRemove('alice', row.client_id);
      throw { code: 'P7502' };
    });
    await page.submit();
    expect(await outboxFor('alice', 'room')).toEqual([]);
  });
  it('does not open a failed message for resend if the server confirms it during recovery', async () => {
    const { page, send, secure } = await setup();
    page['form'].controls.body.setValue('queued');
    send.mockRejectedValueOnce({ status: 504 }).mockRejectedValueOnce(new ChatRetryExpired());
    await page.submit();
    page['resendWaiting']();
    await vi.waitFor(() => expect(page['messages']()[0].deliveryUnknown).toBe(true));
    const failed = page['messages']()[0];
    secure.recover.mockImplementationOnce(async () => {
      const confirmed = { ...failed, failed: false, id: 'server-confirmed' };
      page['upsert'](confirmed);
      return { text: 'queued', media: [] };
    });
    await page['recoverFailed'](failed);
    expect(page['reviewed']()).toBeNull();
  });
});

describe('draft isolation', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('clears only the saved draft before realtime can acknowledge a pending request', async () => {
    const { page, send, secure } = await setup();
    page['form'].controls.body.setValue('once');
    let cleared = false;
    secure.clearSubmittedDraft.mockImplementation(async () => {
      await Promise.resolve();
      cleared = true;
    });
    let cleanedAtAck = false;
    send.mockImplementationOnce(async (row) => {
      page['upsert']({ ...row, id: 'server', pending: false });
      await vi.waitFor(async () => expect(await outboxFor('alice', 'room')).toEqual([]));
      cleanedAtAck = cleared;
      throw { status: 504 };
    });
    await page.submit();
    expect(cleanedAtAck).toBe(true);
    expect(page['form'].controls.body.value).toBe('');
  });
  it('ignores a draft read that finishes after recording has started', async () => {
    const { page, secure } = await setup();
    vi.spyOn(secure, 'readComposerDraft').mockImplementation(async () => {
      page['voice'].active.set(true);
      return { text: 'draft from tab B' };
    });
    await page['refreshKeys']();
    expect(page['form'].controls.body.value).toBe('');
  });
  it('does not send a hidden draft from another tab as part of a recording', async () => {
    const { page, secure, encrypt } = await setup();
    const voice = page['voice'];
    voice.active.set(true);
    vi.spyOn(voice, 'stop').mockResolvedValue({
      blob: new Blob(['demo'], { type: 'audio/webm' }),
      duration: 1,
      peaks: '333',
      ext: 'webm',
    });
    vi.spyOn(secure, 'readComposerDraft').mockResolvedValue({
      text: 'unfinished draft from tab B',
    });
    await page['refreshKeys']();
    await page['sendVoice']();
    expect(encrypt).toHaveBeenCalledOnce();
    expect(encrypt.mock.calls[0][1]).toBe('');
  });
  it('does not restore the submitted text on a fresh page that recovered its outbox', async () => {
    const { page, secure, send, fixture } = await setup();
    const text = 'sent once';
    let persisted = text;
    secure.clearSubmittedDraft.mockImplementation(() => {
      persisted = '';
    });
    vi.spyOn(secure, 'readComposerDraft').mockImplementation(async () => ({ text: persisted }));
    page['form'].controls.body.setValue(text);
    send.mockImplementationOnce(() => new Promise(() => {}));
    void page.submit();
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(await outboxFor('alice', 'room')).toHaveLength(1);
    fixture.destroy();
    send.mockImplementationOnce(async (row) => ({ ...row, id: 'acknowledged', pending: false }));
    const second = TestBed.createComponent(ChannelPage);
    second.componentRef.setInput('slug', 'general');
    second.detectChanges();
    await second.whenStable();
    const opened = second.componentInstance;
    await vi.waitFor(() => expect(opened['messages']()[0]?.id).toBe('acknowledged'));
    expect(await outboxFor('alice', 'room')).toHaveLength(0);
    expect(opened['form'].controls.body.value).toBe('');
  });
});
