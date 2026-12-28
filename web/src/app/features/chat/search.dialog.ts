import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  linkedSignal,
  untracked,
  inject,
  signal,
  type OnDestroy,
} from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { formatClubInstant } from '../../shared/time/club-time';
import { AuthService } from '../../core/auth.service';
import { ClubService } from '../../core/club.service';
import { chatNow, messageDeadline } from './chat-clock';
import type { Message, SearchHit } from './chat.data';
import { ChatService } from './chat.service';
import {
  LocalChatReader,
  type LocalSearchHit,
  searchable,
  type SearchChannel,
} from './local-chat-reader.service';
import { SealedChatService } from './sealed-chat.service';

export interface SearchData {
  clubId: string;
  /** Search one chat only. */
  channelId?: string | null;
  /** Chats the results can be in: id → name and slug. */
  chats: SearchChannel[];
  /** user id → display name. */
  names: Record<string, string>;
  myId: string | null;
}

/** Where to go: the chat's slug and the message. */
export interface SearchPick {
  slug: string;
  messageId: string;
}

/** Find messages: in one chat (from its ⋮ menu) or in all chats (Chat tab). */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatDialogModule, MatButtonModule, MatIconModule, MatProgressSpinnerModule],
  template: `
    <div class="bar">
      <mat-icon aria-hidden="true">search</mat-icon>
      <input
        type="search"
        [placeholder]="data.channelId ? 'Search this chat' : 'Search all chats'"
        aria-label="Search messages"
        enterkeyhint="search"
        autocomplete="off"
        autocorrect="off"
        spellcheck="false"
        [value]="query()"
        (input)="typed($event)"
      />
      <button mat-icon-button type="button" mat-dialog-close aria-label="Close search">
        <mat-icon>close</mat-icon>
      </button>
    </div>
    <mat-dialog-content>
      @if (query().trim().length < 2) {
        <p class="muted center">Type at least 2 letters.</p>
      } @else if (!hits().length && !loading() && !failed()) {
        <p class="muted center">
          {{ next() ? 'No matches in the messages checked so far.' : 'No messages found.' }}
        </p>
      } @else {
        <ul>
          @for (h of hits(); track h.id) {
            <li>
              <button type="button" class="hit" (click)="pick(h)">
                <span class="top">
                  <strong>{{ who(h) }}</strong>
                  @if (!data.channelId) {
                    <span class="muted">· {{ chatName(h) }}</span>
                  }
                  <span class="muted when">{{ when(h.created_at) }}</span>
                </span>
                <span class="text">
                  @for (part of parts(h.body); track $index) {
                    @if (part.hit) {
                      <mark>{{ part.text }}</mark>
                    } @else {
                      {{ part.text }}
                    }
                  }
                </span>
              </button>
            </li>
          }
        </ul>
      }
      @if (loading()) {
        <div class="center" role="status" aria-label="Checking messages">
          <mat-spinner diameter="28" />
        </div>
      } @else if (failed()) {
        <div class="center">
          <button mat-button type="button" (click)="loadPage()">Try search again</button>
        </div>
      } @else if (next()) {
        <div class="center">
          <button mat-button type="button" (click)="loadPage()">Search older messages</button>
        </div>
      }
    </mat-dialog-content>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      max-block-size: 80dvh;
    }
    .bar {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 8px 8px 16px;
      border-block-end: 1px solid var(--mat-sys-outline-variant);
    }
    input {
      flex: 1;
      min-inline-size: 0;
      border: 0;
      outline: 0;
      background: none;
      color: var(--mat-sys-on-surface);
      font: var(--mat-sys-body-large);
    }
    mat-dialog-content {
      padding: 0 !important;
    }
    ul {
      margin: 0;
      padding: 4px 0;
      list-style: none;
    }
    .hit {
      display: grid;
      gap: 2px;
      inline-size: 100%;
      padding: 10px 16px;
      border: 0;
      background: none;
      color: inherit;
      font: inherit;
      text-align: start;
      cursor: pointer;
    }
    .hit:hover,
    .hit:focus-visible {
      background: var(--mat-sys-surface-container-high);
      outline: 0;
    }
    .top {
      display: flex;
      align-items: baseline;
      gap: 4px;
      min-inline-size: 0;
      font: var(--mat-sys-label-large);
    }
    .when {
      margin-inline-start: auto;
      white-space: nowrap;
      font: var(--mat-sys-label-small);
    }
    .text {
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
      font: var(--mat-sys-body-medium);
      overflow-wrap: anywhere;
    }
    mark {
      border-radius: 3px;
      background: var(--mat-sys-tertiary-container);
      color: var(--mat-sys-on-tertiary-container);
    }
    .center {
      display: flex;
      justify-content: center;
      padding: 24px 16px;
      margin: 0;
      text-align: center;
    }
    .muted {
      color: var(--mat-sys-on-surface-variant);
    }
  `,
})
export class SearchDialog implements OnDestroy {
  protected readonly data = inject<SearchData>(MAT_DIALOG_DATA);
  private readonly ref = inject<MatDialogRef<SearchDialog, SearchPick>>(MatDialogRef);
  private readonly chat = inject(ChatService);
  private readonly reader = inject(LocalChatReader);
  private readonly secure = inject(SealedChatService);
  private readonly auth = inject(AuthService);
  private readonly club = inject(ClubService);

  protected readonly query = signal('');
  protected readonly loading = signal(false);
  protected readonly failed = signal(false);
  protected readonly next = signal<Pick<Message, 'created_at' | 'id'> | undefined>(undefined);
  private readonly owner = computed(() => {
    const user = this.auth.user()?.id;
    const membership = this.club.membership();
    return user &&
      user === this.data.myId &&
      membership?.user_id === user &&
      membership.club_id === this.data.clubId &&
      this.club.hasAccess()
      ? { user, keys: this.secure.revision(), checks: this.secure.verificationRevision() }
      : null;
  });
  private readonly chats = computed(() => new Map(this.data.chats.map((c) => [c.id, c])));
  private readonly results = linkedSignal({
    source: this.owner,
    computation: (): LocalSearchHit[] => [],
  });
  private readonly clock = signal(chatNow());
  // Keep the search limited to its initial scope. A deep link can open
  // before the global overview arrives, so retain the room's own metadata.
  private readonly available = computed(() => {
    const channels = this.chat.channels() ?? this.data.chats;
    return new Map(
      channels
        .filter(
          (c) => this.chats().has(c.id) && (!this.data.channelId || this.data.channelId === c.id),
        )
        .map((c) => [c.id, c]),
    );
  });
  protected readonly hits = computed(() => {
    if (!this.owner()) return [];
    const available = this.available();
    const now = this.clock();
    return this.results().filter((hit) => searchable(hit, available.get(hit.channel_id), now));
  });
  private timer?: ReturnType<typeof setTimeout>;
  private expiry?: ReturnType<typeof setTimeout>;
  private seq = 0;
  private refreshSeq = 0;
  private destroyed = false;

  constructor() {
    effect(() => {
      const owner = this.owner();
      untracked(() => {
        if (!owner) {
          this.ref.close();
          return;
        }
        if (this.query().trim().length >= 2) this.start(this.query());
      });
    });
    // The global chat state is refreshed after message updates, deletes, or
    // reconnects. Also check periodically for bulk deletes while the dialog is open.
    effect(() => {
      this.chat.channels();
      untracked(() => void this.recheck());
    });
    document.addEventListener('visibilitychange', this.visible);
  }

  private readonly visible = () => {
    if (document.visibilityState === 'visible') void this.recheck();
  };
  private readonly heartbeat = setInterval(this.visible, 20_000);

  private scope(user: string) {
    return {
      user,
      club: this.data.clubId,
      channels: this.available(),
      channel: this.data.channelId,
    };
  }

  protected typed(e: Event): void {
    this.start((e.target as HTMLInputElement).value);
  }

  private start(q: string): void {
    clearTimeout(this.timer);
    ++this.seq;
    ++this.refreshSeq;
    this.query.set(q);
    this.results.set([]);
    this.next.set(undefined);
    this.failed.set(false);
    this.loading.set(q.trim().length >= 2);
    if (this.loading()) this.timer = setTimeout(() => void this.loadPage(), 250);
  }

  protected async loadPage(): Promise<void> {
    const owner = this.owner();
    const q = this.query().trim();
    if (!owner || q.length < 2) return;
    const seq = ++this.seq;
    this.loading.set(true);
    this.failed.set(false);
    const current = () => !this.destroyed && seq === this.seq && owner === this.owner();
    try {
      let next = this.next();
      const channels = this.chat.channels();
      let hits: LocalSearchHit[] = [];
      // Check a few pages when there are no matches before asking to go further.
      for (let page = 0; page < 3; page++) {
        const batch = await this.reader.searchPage(this.scope(owner.user), q, next);
        if (!current()) return;
        hits.push(...batch.hits);
        next = batch.next;
        if (hits.length || !next) break;
      }
      // The visible channel list might have changed while a page was in flight.
      // Re-read the new matches before revealing them if there was intervening activity.
      const currentChannels = this.chat.channels();
      if (hits.length && channels !== currentChannels) {
        hits = await this.reader.refreshHits(this.scope(owner.user), hits, q);
        if (!current()) return;
        if (currentChannels !== this.chat.channels()) {
          this.failed.set(true);
          return;
        }
      }
      ++this.refreshSeq;
      this.next.set(next);
      this.results.update((previous) => [...previous, ...hits]);
      this.scheduleExpiry();
    } catch {
      if (current()) this.failed.set(true);
    } finally {
      if (current()) this.loading.set(false);
    }
  }

  private scheduleExpiry(): void {
    clearTimeout(this.expiry);
    const now = chatNow();
    this.clock.set(now);
    const available = this.available();
    const kept = this.results().filter((hit) =>
      searchable(hit, available.get(hit.channel_id), now),
    );
    if (kept.length !== this.results().length) this.results.set(kept);
    const soonest = Math.min(
      ...kept.map((hit) => messageDeadline(hit, available.get(hit.channel_id)!)),
    );
    if (Number.isFinite(soonest))
      this.expiry = setTimeout(
        () => this.scheduleExpiry(),
        Math.max(1, Math.min(soonest - now, 2_147_483_647)),
      );
  }

  private async recheck(): Promise<void> {
    this.scheduleExpiry();
    const owner = this.owner();
    const previous = this.hits();
    const seq = ++this.refreshSeq;
    // Drop results that are no longer in scope, even if the same channel is
    // added back to the list later.
    if (previous.length !== this.results().length) this.results.set(previous);
    if (!owner || !previous.length) return;
    const q = this.query().trim();
    const current = () => !this.destroyed && seq === this.refreshSeq && owner === this.owner();
    try {
      const refreshed: LocalSearchHit[] = [];
      // Limit URL lengths for large result sets.
      for (let offset = 0; offset < previous.length; offset += 40) {
        const batch = await this.reader.refreshHits(
          this.scope(owner.user),
          previous.slice(offset, offset + 40),
          q,
        );
        if (!current()) return;
        refreshed.push(...batch);
      }
      this.results.set(refreshed);
      this.scheduleExpiry();
    } catch {
      // If the device cannot recheck access, hide the cached results.
      if (current()) {
        this.results.set([]);
        this.next.set(undefined);
        this.failed.set(true);
      }
    }
  }

  protected who(h: SearchHit): string {
    if (h.sender_id && h.sender_id === this.data.myId) return 'You';
    return (h.sender_id && this.data.names[h.sender_id]) || 'Someone';
  }

  protected chatName(h: SearchHit): string {
    return this.chats().get(h.channel_id)?.name ?? '';
  }

  protected when(iso: string): string {
    return formatClubInstant(iso);
  }

  /** The text split around the matches, so they can be highlighted. */
  protected parts(body: string): { text: string; hit: boolean }[] {
    const q = this.query().trim().toLowerCase();
    if (!q) return [{ text: body, hit: false }];
    // Start a little before the first match so it's visible in two lines.
    const first = body.toLowerCase().indexOf(q);
    const text = first > 60 ? '…' + body.slice(first - 40) : body;
    const lower = text.toLowerCase();
    const out: { text: string; hit: boolean }[] = [];
    let i = 0;
    while (i < text.length) {
      const j = lower.indexOf(q, i);
      if (j < 0) {
        out.push({ text: text.slice(i), hit: false });
        break;
      }
      if (j > i) out.push({ text: text.slice(i, j), hit: false });
      out.push({ text: text.slice(j, j + q.length), hit: true });
      i = j + q.length;
    }
    return out;
  }

  protected async pick(h: LocalSearchHit): Promise<void> {
    const owner = this.owner();
    const sameVersion = (row: LocalSearchHit) =>
      row.id === h.id &&
      row.channel_id === h.channel_id &&
      row.updated_at === h.updated_at &&
      row.created_at === h.created_at &&
      row.sender_id === h.sender_id &&
      row.sealed === h.sealed;
    const visible = () =>
      this.hits().some(
        (row) => sameVersion(row) && searchable(row, this.available().get(h.channel_id)),
      );
    if (!owner || !visible()) return;
    const seq = this.seq;
    const query = this.query().trim();
    const current = () =>
      !this.destroyed &&
      seq === this.seq &&
      owner === this.owner() &&
      this.query().trim() === query;
    const remove = () => this.results.update((rows) => rows.filter((hit) => !sameVersion(hit)));
    try {
      const matches = await this.reader.refreshHits(this.scope(owner.user), [h], query);
      if (!current() || !visible()) return;
      const channel = this.available().get(h.channel_id);
      if (channel && matches.some((row) => sameVersion(row) && searchable(row, channel)))
        this.ref.close({ slug: channel.slug, messageId: h.id });
      else remove();
    } catch {
      if (current() && visible()) {
        remove();
        this.failed.set(true);
      }
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    clearTimeout(this.timer);
    clearTimeout(this.expiry);
    clearInterval(this.heartbeat);
    document.removeEventListener('visibilitychange', this.visible);
  }
}

/** Opens the search dialog; resolves with the picked message, or undefined. */
export async function openSearch(
  dialog: import('@angular/material/dialog').MatDialog,
  data: SearchData,
): Promise<SearchPick | undefined> {
  const { firstValueFrom } = await import('rxjs');
  const ref = dialog.open<SearchDialog, SearchData, SearchPick>(SearchDialog, {
    data,
    width: '560px',
    maxWidth: '95vw',
    position: { top: '8dvh' },
    autoFocus: 'input',
  });
  return firstValueFrom(ref.afterClosed());
}
