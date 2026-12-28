import { isEncryptedText } from './encrypted-text';
import { MatBottomSheet } from '@angular/material/bottom-sheet';
import { LongPress } from '../../shared/ui/long-press';
import {
  ChannelActionsSheet,
  type ChannelAction,
  type ChannelActionsData,
} from './channel-actions.sheet';
import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../../core/auth.service';
import { ClubService, displayName } from '../../core/club.service';
import { Avatar } from '../../shared/ui/avatar';
import { MembersData, type MemberRow } from '../members/members.data';
import { NotifyService } from '../../core/notify.service';
import { formatClubInstant, localDate } from '../../shared/time/club-time';
import { PageState } from '../../shared/ui/page-state';
import { ChannelSettingsDialog, type ChannelSettingsData } from './channel-settings.dialog';
import { ChatData, expiryLabel, type Channel, type ChannelOverview } from './chat.data';
import { ChatService } from './chat.service';
import { outboxSubmittedDrafts } from './chat-storage';
import { SealedChatService } from './sealed-chat.service';
import { LocalChatReader, previewableChannel } from './local-chat-reader.service';
import { chatNow, messageDeadline } from './chat-clock';
import { OnlineNow } from './online-now';
import { ClubEmojiService } from '../emoji/club-emoji.service';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    LongPress,
    NgTemplateOutlet,
    RouterLink,
    MatButtonModule,
    MatIconModule,
    PageState,
    OnlineNow,
    Avatar,
  ],
  template: `
    <header class="page-header row">
      <div>
        <h1>Chat</h1>
        <p class="muted">Messages are visible to club members only.</p>
      </div>
      <div class="head-actions">
        <a mat-stroked-button routerLink="/chat/members/all">
          <mat-icon>group</mat-icon>
          Members
        </a>
        @if (canCreate()) {
          <button mat-stroked-button type="button" (click)="create()">
            <mat-icon>add</mat-icon>
            Channel
          </button>
        }
      </div>
    </header>

    <label class="search">
      <mat-icon aria-hidden="true">search</mat-icon>
      <input
        type="search"
        placeholder="Search people and chats"
        aria-label="Search people and chats"
        autocomplete="off"
        [value]="query()"
        (input)="query.set($any($event.target).value)"
      />
      @if (query()) {
        <button mat-icon-button type="button" aria-label="Clear search" (click)="query.set('')">
          <mat-icon>close</mat-icon>
        </button>
      }
    </label>

    @if (query().trim(); as q) {
      <ul class="channels" role="list" aria-label="Search results">
        @for (c of foundChats(); track c.id) {
          <li>
            <a [routerLink]="['/chat', c.slug]" class="channel">
              @if (c.photo_path) {
                <app-avatar class="kind-photo" [path]="c.photo_path" [name]="c.name" [size]="36" />
              } @else {
                <mat-icon class="kind" aria-hidden="true">{{ icon(c) }}</mat-icon>
              }
              <span class="body">
                <strong>{{ c.name }}</strong>
              </span>
            </a>
          </li>
        }
        @for (m of foundPeople(); track m.user_id) {
          <li>
            <button type="button" class="channel person" (click)="message(m)">
              <app-avatar
                [path]="m.profile.avatar_path"
                [url]="m.profile.avatar_url"
                [name]="name(m)"
                [size]="36"
                [presenceOf]="m.user_id"
              />
              <span class="body">
                <strong>{{ name(m) }}</strong>
                @if (m.profile.nickname) {
                  <span class="muted">{{ m.profile.first_name }} {{ m.profile.last_name }}</span>
                }
              </span>
              <mat-icon class="go" aria-hidden="true">chat_bubble_outline</mat-icon>
            </button>
          </li>
        }
        @if (!foundChats().length && !foundPeople().length) {
          <li class="muted none">No people or chats called “{{ q }}”.</li>
        }
      </ul>
      <button mat-button type="button" class="in-messages" (click)="search()">
        <mat-icon>manage_search</mat-icon>
        Search messages instead
      </button>
    } @else {
      <app-online-now />

      @if (chat.error()) {
        <app-page-state kind="error" title="Couldn't load chat" (retry)="chat.refresh()" />
      } @else if (active(); as list) {
        <ul class="channels" role="list">
          @for (c of list; track c.id) {
            <li>
              <a
                [routerLink]="['/chat', c.slug]"
                class="channel"
                (appLongPress)="actions(c)"
                [class.unread]="c.unread && !quiet(c)"
              >
                @if (c.photo_path) {
                  <app-avatar
                    class="kind-photo"
                    [path]="c.photo_path"
                    [name]="c.name"
                    [size]="36"
                  />
                } @else {
                  <mat-icon class="kind" aria-hidden="true">{{ icon(c) }}</mat-icon>
                }
                <span class="body">
                  <span class="top">
                    <strong>{{ c.name }}</strong>
                    @if (c.muted) {
                      <mat-icon class="muted-icon" aria-label="Muted">notifications_off</mat-icon>
                    }
                    @if (c.clears_each_turn) {
                      <mat-icon
                        class="muted-icon"
                        aria-label="Clears when a new organizer turn starts"
                        title="Clears when a new organizer turn starts"
                      >
                        auto_delete
                      </mat-icon>
                    }
                    @if (c.expires_at) {
                      <mat-icon
                        class="muted-icon"
                        [attr.aria-label]="expiry(c)"
                        [title]="expiry(c)"
                      >
                        timer
                      </mat-icon>
                    }
                    @if (c.last_message; as m) {
                      <span class="time muted">{{ time(m.created_at) }}</span>
                    }
                  </span>
                  <span class="bottom">
                    <span class="preview muted">
                      @if (draftOf(c.id); as d) {
                        <span class="draft">Draft:</span>
                        {{ d }}
                      } @else {
                        <ng-container
                          *ngTemplateOutlet="rich; context: { $implicit: preview(c) }"
                        />
                      }
                    </span>
                    <ng-container *ngTemplateOutlet="seen; context: { $implicit: c }" />
                  </span>
                </span>
                @if (c.unread && !quiet(c)) {
                  <span class="badge" [attr.aria-label]="c.unread + ' unread'">
                    {{ c.unread > 99 ? '99+' : c.unread }}
                  </span>
                }
              </a>
            </li>
          }
        </ul>
        @if (direct().length) {
          <h2 class="section muted">Private chats</h2>
          <ul class="channels" role="list">
            @for (c of direct(); track c.id) {
              <li>
                <a
                  [routerLink]="['/chat', c.slug]"
                  class="channel"
                  (appLongPress)="actions(c)"
                  [class.unread]="c.unread && !c.muted"
                >
                  @if (peerOf(c); as p) {
                    <app-avatar
                      [path]="p.profile.avatar_path"
                      [url]="p.profile.avatar_url"
                      [name]="peerName(c)"
                      [size]="32"
                      [presenceOf]="p.user_id"
                    />
                  }
                  <span class="body">
                    <span class="top">
                      <strong>{{ peerName(c) }}</strong>
                      @if (c.muted) {
                        <mat-icon class="muted-icon" aria-label="Muted">notifications_off</mat-icon>
                      }
                      @if (latestAt(c); as at) {
                        <span class="time muted">{{ time(at) }}</span>
                      }
                    </span>
                    <span class="bottom">
                      <span class="preview muted">
                        @if (draftOf(c.id); as d) {
                          <span class="draft">Draft:</span>
                          {{ d }}
                        } @else {
                          <ng-container
                            *ngTemplateOutlet="rich; context: { $implicit: directPreview(c) }"
                          />
                        }
                      </span>
                      <ng-container *ngTemplateOutlet="seen; context: { $implicit: c }" />
                    </span>
                  </span>
                  @if (c.unread && !c.muted) {
                    <span class="badge" [attr.aria-label]="c.unread + ' unread'">
                      {{ c.unread > 99 ? '99+' : c.unread }}
                    </span>
                  }
                </a>
              </li>
            }
          </ul>
          <p class="muted hint">Private chat messages disappear after 24 hours.</p>
        }
        @if (archived().length) {
          <h2 class="section muted">Archived</h2>
          <ul class="channels" role="list">
            @for (c of archived(); track c.id) {
              <li>
                <a [routerLink]="['/chat', c.slug]" class="channel">
                  <mat-icon class="kind" aria-hidden="true">inventory_2</mat-icon>
                  <span class="body">
                    <strong>{{ c.name }}</strong>
                  </span>
                </a>
              </li>
            }
          </ul>
        }
      } @else {
        <app-page-state kind="loading" />
      }
    }

    <!-- Small pictures of who has seen the last message. -->
    <ng-template #seen let-c>
      @if (seenBy(c); as people) {
        <span class="seen" [attr.aria-label]="'Seen by ' + seenNames(people)">
          @for (p of people.slice(0, 3); track p.user_id) {
            <app-avatar
              [path]="p.profile.avatar_path"
              [url]="p.profile.avatar_url"
              [name]="name(p)"
              [size]="16"
            />
          }
          @if (people.length > 3) {
            <span class="more">+{{ people.length - 3 }}</span>
          }
        </span>
      }
    </ng-template>

    <!-- Preview text with club emoji (:name:) shown as their pictures. -->
    <ng-template #rich let-text>
      @for (p of clubEmoji.parts(text); track $index) {
        @if (p.url) {
          <img class="preview-emoji" [src]="p.url" [alt]="p.text" draggable="false" />
        } @else {
          {{ p.text }}
        }
      }
    </ng-template>
  `,
  styles: `
    .row {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
    }
    .search {
      display: flex;
      align-items: center;
      gap: 10px;
      margin-block-end: 12px;
      padding: 0 4px 0 16px;
      min-block-size: 44px;
      border-radius: 24px;
      background: var(--mat-sys-surface-container-high);
      color: var(--mat-sys-on-surface-variant);
    }
    .search:focus-within {
      outline: 2px solid var(--mat-sys-primary);
    }
    .search input {
      flex: 1;
      min-inline-size: 0;
      border: 0;
      outline: 0;
      background: none;
      color: var(--mat-sys-on-surface);
      font: var(--mat-sys-body-large);
    }
    .draft {
      color: var(--mat-sys-error);
      font-weight: 500;
    }
    .person {
      inline-size: 100%;
      border: 0;
      background: none;
      color: inherit;
      text-align: start;
      cursor: pointer;
    }
    .person .muted {
      display: block;
    }
    .none {
      padding: 12px 4px;
    }
    .in-messages {
      margin-block-start: 8px;
    }
    .head-actions {
      display: flex;
      flex-direction: column;
      align-items: stretch;
      gap: 8px;
      flex-shrink: 0;
    }
    .channels {
      list-style: none;
      margin: 0;
      padding: 0;
      border-radius: 16px;
      border: 1px solid var(--mat-sys-outline-variant);
      overflow: hidden;
      background: var(--mat-sys-surface);
    }
    .channels li + li {
      border-block-start: 1px solid var(--mat-sys-outline-variant);
    }
    .channel {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 12px 16px;
      color: inherit;
      text-decoration: none;
    }
    .channel:hover {
      background: var(--mat-sys-surface-container-low);
    }
    .channel:focus-visible {
      outline: 2px solid var(--mat-sys-primary);
      outline-offset: -2px;
    }
    .kind {
      color: var(--mat-sys-on-surface-variant);
    }
    .kind-photo {
      flex: none;
      margin-inline: -6px;
    }
    .body {
      display: grid;
      flex: 1;
      min-inline-size: 0;
    }
    .top {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .unread strong {
      font-weight: 700;
    }
    .unread .preview {
      color: var(--mat-sys-on-surface);
    }
    .time {
      margin-inline-start: auto;
      font: var(--mat-sys-body-small);
      flex: none;
    }
    .preview {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font: var(--mat-sys-body-medium);
    }
    .preview-emoji {
      inline-size: 1.25em;
      block-size: 1.25em;
      object-fit: contain;
      vertical-align: -0.25em;
    }
    .muted-icon {
      font-size: 16px;
      inline-size: 16px;
      block-size: 16px;
      color: var(--mat-sys-on-surface-variant);
    }
    .badge {
      min-inline-size: 22px;
      padding: 2px 6px;
      border-radius: 11px;
      text-align: center;
      font: var(--mat-sys-label-small);
      background: var(--mat-sys-primary);
      color: var(--mat-sys-on-primary);
    }
    .bottom {
      display: flex;
      align-items: center;
      gap: 8px;
      min-inline-size: 0;
    }
    .bottom .preview {
      flex: 1;
      min-inline-size: 0;
    }
    .seen {
      display: inline-flex;
      align-items: center;
      flex: none;
    }
    .seen app-avatar + app-avatar {
      margin-inline-start: -4px;
      box-shadow: 0 0 0 1.5px var(--mat-sys-surface);
    }
    .more {
      margin-inline-start: 2px;
      font: var(--mat-sys-label-small);
      color: var(--mat-sys-on-surface-variant);
    }
    .hint {
      margin: 8px 4px 0;
      font: var(--mat-sys-body-small);
    }
    .section {
      font: var(--mat-sys-title-small);
      margin: 24px 0 8px;
    }
  `,
})
export class ChatListPage {
  protected readonly chat = inject(ChatService);
  protected readonly clubEmoji = inject(ClubEmojiService);
  protected readonly club = inject(ClubService);
  private readonly notify = inject(NotifyService);
  private readonly router = inject(Router);
  private readonly dialog = inject(MatDialog);
  private readonly sheet = inject(MatBottomSheet);
  private readonly data = inject(ChatData);
  private readonly auth = inject(AuthService);
  private readonly generation = this.auth.generation();
  private readonly destroyed = inject(DestroyRef);
  private readonly current = () =>
    !this.destroyed.destroyed && this.generation === this.auth.generation();
  private readonly secure = inject(SealedChatService);
  private readonly reader = inject(LocalChatReader);

  /** Long-press a channel: mark read/unread, mute. */
  protected actions(c: ChannelOverview): void {
    const data: ChannelActionsData = {
      name: c.kind === 'direct' ? this.peerName(c) : c.name,
      unread: c.unread > 0,
      muted: c.muted,
    };
    this.sheet
      .open<ChannelActionsSheet, ChannelActionsData, ChannelAction>(ChannelActionsSheet, { data })
      .afterDismissed()
      .subscribe((action) => {
        if (action) void this.apply(c, action);
      });
  }

  private async apply(c: ChannelOverview, action: ChannelAction): Promise<void> {
    if (!this.current()) return;
    try {
      if (action === 'read') {
        this.chat.clearUnread(c.id);
        await this.data.markRead(c.id);
      } else if (action === 'unread') {
        await this.data.markUnread(c.id);
      } else {
        await this.data.setMuted(c.id, action === 'mute');
        if (!this.current()) return;
        this.chat.setMutedLocally(c.id, action === 'mute');
      }
      if (this.current()) await this.chat.refresh();
    } catch (e) {
      if (this.current()) this.notify.error(e, 'Could not update the channel.');
    }
  }

  /** Search all chats; picking a result opens that chat at the message. */
  protected async search(): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId) return;
    const chats = (this.chat.channels() ?? []).map((c) => ({
      id: c.id,
      slug: c.slug,
      name: c.kind === 'direct' ? this.peerName(c) : c.name,
      visibility: c.visibility,
      is_member: c.is_member,
      kind: c.kind,
      expires_at: c.expires_at,
    }));
    const names: Record<string, string> = {};
    for (const m of this.members()) names[m.user_id] = displayName(m.profile);
    const { openSearch } = await import('./search.dialog');
    if (!this.current()) return;
    const pick = await openSearch(this.dialog, {
      clubId,
      chats,
      names,
      myId: this.club.membership()?.user_id ?? null,
    });
    if (pick && this.current())
      void this.router.navigate(['/chat', pick.slug], { queryParams: { m: pick.messageId } });
  }

  /** Any active member can create channels. */
  protected readonly canCreate = computed(() => this.club.membership()?.status === 'active');
  protected readonly active = computed(
    () => this.chat.channels()?.filter((c) => !c.is_archived && c.kind !== 'direct') ?? null,
  );
  /** Private chats with messages (they empty out as messages disappear) or an unsent draft. */
  protected readonly direct = computed(() => {
    this.messageRefresh();
    const now = chatNow();
    const drafts = this.drafts();
    const at = (c: ChannelOverview) => this.latestAt(c) ?? '';
    return (
      this.chat
        .channels()
        ?.flatMap((c): ChannelOverview[] => {
          if (c.kind !== 'direct') return [];
          if (c.last_message && messageDeadline(c.last_message, c) > now) return [c];
          // A draft outlives the last message, its read receipts and any reactions.
          if (!drafts.has(c.id)) return [];
          return c.last_message
            ? [{ ...c, last_message: null, last_reaction: null, unread: 0 }]
            : [c];
        })
        // Chats with only a draft first, then newest activity.
        .sort(
          (a, b) => Number(!b.last_message) - Number(!a.last_message) || at(b).localeCompare(at(a)),
        ) ?? []
    );
  });

  private readonly draftOwner = computed(() => {
    const user = this.auth.user()?.id;
    const membership = this.club.membership();
    return user && membership?.user_id === user && this.club.hasAccess()
      ? { user, club: membership.club_id, revision: this.secure.revision() }
      : null;
  });
  private readonly messageOwner = computed(() => {
    const owner = this.draftOwner();
    return owner && { owner, verification: this.secure.verificationRevision() };
  });
  private readonly messagePreviews = linkedSignal({
    source: this.messageOwner,
    computation: (): ReadonlyMap<
      string,
      { created: string; sender?: string | null; text: string }
    > => new Map(),
  });
  private readonly messageRefresh = signal(0);

  private async readMessagePreviews(
    user: string,
    channels: ChannelOverview[],
    active: () => boolean,
  ) {
    const matched = channels.filter(previewableChannel);
    const previews = new Map<string, { created: string; sender?: string | null; text: string }>();
    // Limit parallel roster lookups when first opening the chat list.
    for (let index = 0; index < matched.length && active(); index += 6) {
      await Promise.all(
        matched.slice(index, index + 6).map(async (channel) => {
          const last = channel.last_message!;
          const text = await this.reader.preview(user, channel).catch(() => null);
          if (text && active() && previewableChannel(channel))
            previews.set(channel.id, { created: last.created_at, sender: last.sender_id, text });
        }),
      );
    }
    return previews;
  }

  private readonly draftRefresh = signal(0);
  // Reset decrypted previews as soon as the account, club or keys change.
  private readonly drafts = linkedSignal({
    source: this.draftOwner,
    computation: (): ReadonlyMap<string, string> => new Map(),
  });

  private async readDrafts(user: string, channels: ChannelOverview[]) {
    const previews = new Map<string, string>();
    const submitted = await outboxSubmittedDrafts(user);
    await Promise.all(
      channels
        .filter((c) => !c.is_archived && (c.visibility === 'everyone' || c.is_member))
        .map(async (c) => {
          const draft = await this.secure
            .readDraft(user, c.id, submitted.get(c.id))
            .catch(() => '');
          const text = draft.trim().replace(/\s+/g, ' ').slice(0, 120);
          if (text) previews.set(c.id, text);
        }),
    );
    return previews;
  }

  protected draftOf(channelId: string): string | null {
    return this.drafts().get(channelId) ?? null;
  }

  // ------------------------------------------------------------- people and chat search
  protected readonly query = signal('');
  private static fold(text: string): string {
    return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  }
  private matches(...names: (string | null | undefined)[]): boolean {
    const q = ChatListPage.fold(this.query().trim());
    return !!q && names.some((n) => !!n && ChatListPage.fold(n).includes(q));
  }
  protected readonly foundChats = computed(() =>
    (this.chat.channels() ?? []).filter((c) => c.kind !== 'direct' && this.matches(c.name)),
  );
  protected readonly foundPeople = computed(() => {
    const me = this.club.membership()?.user_id;
    return this.members()
      .filter((m) => m.user_id !== me && m.status !== 'former')
      .filter((m) =>
        this.matches(
          displayName(m.profile),
          m.profile.nickname,
          `${m.profile.first_name ?? ''} ${m.profile.last_name ?? ''}`,
        ),
      );
  });
  /** Opens (or starts) the private chat with this person. */
  protected async message(m: MemberRow): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId) return;
    try {
      const channel = await this.data.openDirect(clubId, m.user_id);
      if (this.current()) void this.router.navigate(['/chat', channel.slug]);
    } catch (e) {
      if (this.current()) this.notify.error(e, 'Could not open the chat.');
    }
  }
  private readonly members = signal<MemberRow[]>([]);
  protected peerOf(c: ChannelOverview): MemberRow | undefined {
    return this.members().find((m) => m.user_id === c.peer_id);
  }
  protected name(m: MemberRow): string {
    return displayName(m.profile);
  }
  /** Members who have seen the channel's last message, or null. */
  protected seenBy(c: ChannelOverview): MemberRow[] | null {
    const ids = c.last_message?.seen_by ?? [];
    const people = ids
      .map((id) => this.members().find((m) => m.user_id === id))
      .filter((m): m is MemberRow => !!m);
    return people.length ? people : null;
  }
  protected seenNames(people: MemberRow[]): string {
    return people.map((p) => displayName(p.profile)).join(', ');
  }
  protected peerName(c: ChannelOverview): string {
    const p = this.peerOf(c);
    return p ? displayName(p.profile) : 'Former member';
  }
  protected readonly archived = computed(
    () => this.chat.channels()?.filter((c) => c.is_archived) ?? [],
  );

  constructor() {
    void this.chat.refresh();
    effect((onCleanup) => {
      const owner = this.draftOwner();
      const channels = this.chat.channels();
      const refresh = this.draftRefresh();
      if (!owner || !channels) return;
      let active = true;
      onCleanup(() => (active = false));
      void this.readDrafts(owner.user, channels).then((previews) => {
        if (
          active &&
          this.draftOwner() === owner &&
          this.chat.channels() === channels &&
          this.draftRefresh() === refresh
        )
          this.drafts.set(previews);
      });
    });
    effect((onCleanup) => {
      const owner = this.messageOwner();
      const channels = this.chat.channels();
      const refresh = this.messageRefresh();
      if (!owner || !channels) return;
      let active = true;
      const now = chatNow();
      const until = Math.min(
        ...channels
          .filter((c) => c.last_message)
          .map((c) => messageDeadline(c.last_message!, c))
          .filter((until) => until > now),
      );
      const deadline = Number.isFinite(until)
        ? setTimeout(
            () => this.messageRefresh.update((v) => v + 1),
            Math.max(1, Math.min(until - now, 2_147_483_647)),
          )
        : undefined;
      // Drop expired plaintext now, even if a refresh hangs while offline.
      this.messagePreviews.update((previous) => {
        const kept = new Map(previous);
        for (const [id, entry] of previous) {
          const c = channels.find((channel) => channel.id === id);
          if (
            !c ||
            !previewableChannel(c) ||
            c.last_message?.sender_id !== entry.sender ||
            c.last_message?.created_at !== entry.created
          )
            kept.delete(id);
        }
        return kept.size === previous.size ? previous : kept;
      });
      onCleanup(() => {
        active = false;
        clearTimeout(deadline);
      });
      const current = () =>
        active &&
        this.messageOwner() === owner &&
        this.chat.channels() === channels &&
        refresh === this.messageRefresh();
      void this.readMessagePreviews(owner.owner.user, channels, current).then((previews) => {
        if (current()) {
          for (const channel of channels)
            if (!previewableChannel(channel)) previews.delete(channel.id);
          this.messagePreviews.set(previews);
        }
      });
    });
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        this.draftRefresh.update((value) => value + 1);
        this.messageRefresh.update((value) => value + 1);
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    const refresh = setInterval(() => {
      if (document.visibilityState === 'visible' && this.chat.channels()?.some(previewableChannel))
        this.messageRefresh.update((value) => value + 1);
    }, 20_000);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(refresh);
      document.removeEventListener('visibilitychange', onVisible);
    });
    const clubId = this.club.clubId();
    if (clubId)
      inject(MembersData)
        .list(clubId, ['active', 'paused', 'former'])
        .then((list) => {
          if (this.current()) this.members.set(list);
        })
        .catch((e) => {
          if (this.current()) console.warn('Could not load members', e);
        });
  }

  protected icon(c: ChannelOverview): string {
    if (c.kind === 'announcements') return 'campaign';
    return c.visibility === 'members' ? 'lock' : 'tag';
  }

  protected expiry(c: ChannelOverview): string {
    return expiryLabel(c.expires_at) ?? '';
  }

  /** No unread highlight: muted, or a private channel an admin sees without being in it. */
  protected quiet(c: ChannelOverview): boolean {
    return c.muted || (c.visibility === 'members' && !c.is_member);
  }

  protected preview(c: ChannelOverview): string {
    this.messageRefresh();
    const m = c.last_message;
    if (!m || !(messageDeadline(m, c) > chatNow())) return c.description || 'No messages yet';
    if (m.deleted) return 'Message deleted';
    if (isEncryptedText(m.body)) return 'Encrypted text';
    const local = !m.deleted && previewableChannel(c) && this.messagePreviews().get(c.id);
    const decrypted =
      local &&
      local.created === m.created_at &&
      local.sender === m.sender_id &&
      m.body === 'Encrypted message'
        ? local.text
        : null;
    // Photo-only messages have no text.
    const text =
      m.media === 'gift'
        ? '🎁 Surprise'
        : (decrypted ??
          (m.media === 'location'
            ? '📍 Location'
            : m.media === 'audio'
              ? '🎤 Voice message'
              : m.body || (m.media === 'video' ? '🎥 Video' : '📷 Photo')));
    if (m.kind === 'system') return text;
    const mine = !!m.sender_id && m.sender_id === this.club.membership()?.user_id;
    return `${mine ? 'You' : (m.sender_first_name ?? 'Someone')}: ${text}`;
  }

  /** A private chat's newest reaction, when it's newer than its last message. */
  private newerReaction(c: ChannelOverview): ChannelOverview['last_reaction'] {
    const r = c.last_reaction;
    if (!r) return null;
    const m = c.last_message;
    return !m || r.at > m.created_at ? r : null;
  }

  protected latestAt(c: ChannelOverview): string | null {
    return this.newerReaction(c)?.at ?? c.last_message?.created_at ?? null;
  }

  /** "Reacted 😂 to your message" when that's the newest thing in the chat. */
  protected directPreview(c: ChannelOverview): string {
    const r = this.newerReaction(c);
    if (!r) return this.preview(c);
    if (r.user_id === this.club.membership()?.user_id)
      return r.own_message
        ? `You reacted ${r.emoji} to your own message`
        : `You reacted ${r.emoji} to their message`;
    if (r.own_message) return `Reacted ${r.emoji} to their own message`;
    return r.on_mine ? `Reacted ${r.emoji} to your message` : `Reacted ${r.emoji} to a message`;
  }

  protected time(iso: string): string {
    const sameDay = localDate(new Date(iso)) === localDate();
    return formatClubInstant(
      iso,
      sameDay ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short' },
    );
  }

  async create(): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId) return;
    const ref = this.dialog.open<ChannelSettingsDialog, ChannelSettingsData, Channel>(
      ChannelSettingsDialog,
      { data: { clubId }, autoFocus: 'first-tabbable' },
    );
    const channel = await firstValueFrom(ref.afterClosed());
    if (!channel || !this.current()) return;
    try {
      await this.chat.refresh();
      if (this.current()) await this.router.navigate(['/chat', channel.slug]);
    } catch (e) {
      if (this.current()) this.notify.error(e);
    }
  }
}
