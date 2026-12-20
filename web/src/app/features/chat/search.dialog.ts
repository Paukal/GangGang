import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
  type OnDestroy,
} from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { formatClubInstant } from '../../shared/time/club-time';
import { ChatData, type SearchHit } from './chat.data';

export interface SearchData {
  clubId: string;
  /** Search one chat only. */
  channelId?: string | null;
  /** Chats the results can be in: id → name and slug. */
  chats: { id: string; slug: string; name: string }[];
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
        [value]="query()"
        (input)="typed($event)"
      />
      <button mat-icon-button type="button" mat-dialog-close aria-label="Close search">
        <mat-icon>close</mat-icon>
      </button>
    </div>
    <mat-dialog-content>
      @if (loading()) {
        <div class="center"><mat-spinner diameter="28" /></div>
      } @else if (query().trim().length < 2) {
        <p class="muted center">Type at least 2 letters.</p>
      } @else if (!hits().length) {
        <p class="muted center">No messages found.</p>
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
        @if (hits().length === 50) {
          <p class="muted center">Showing the 50 newest. Type more to narrow it down.</p>
        }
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
  private readonly chat = inject(ChatData);

  protected readonly query = signal('');
  protected readonly hits = signal<SearchHit[]>([]);
  protected readonly loading = signal(false);
  private readonly chats = computed(() => new Map(this.data.chats.map((c) => [c.id, c])));
  private timer?: ReturnType<typeof setTimeout>;
  private seq = 0;

  protected typed(e: Event): void {
    const q = (e.target as HTMLInputElement).value;
    this.query.set(q);
    clearTimeout(this.timer);
    if (q.trim().length < 2) {
      this.hits.set([]);
      this.loading.set(false);
      return;
    }
    this.loading.set(true);
    this.timer = setTimeout(() => void this.run(q.trim()), 250);
  }

  private async run(q: string): Promise<void> {
    const seq = ++this.seq;
    try {
      const hits = await this.chat.search(this.data.clubId, q, this.data.channelId);
      if (seq !== this.seq) return;
      // Only chats this list knows about (e.g. not archived ones it doesn't show).
      this.hits.set(hits.filter((h) => this.chats().has(h.channel_id)));
    } catch (e) {
      console.warn('Search failed', e);
      if (seq === this.seq) this.hits.set([]);
    } finally {
      if (seq === this.seq) this.loading.set(false);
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

  protected pick(h: SearchHit): void {
    const chat = this.chats().get(h.channel_id);
    if (chat) this.ref.close({ slug: chat.slug, messageId: h.id });
  }

  ngOnDestroy(): void {
    clearTimeout(this.timer);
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
