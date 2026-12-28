import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { AuthService } from '../../core/auth.service';
import { NotifyService } from '../../core/notify.service';
import { formatClubInstant, localDate } from '../../shared/time/club-time';
import { PageState } from '../../shared/ui/page-state';
import { NotificationService } from './notification.service';
import { CATEGORY_ICON, NotificationsData, type AppNotification } from './notifications.data';

import { EmojiText } from '../emoji/emoji-text';
interface ChatGroup {
  url: string;
  latest: AppNotification;
  items: AppNotification[];
}

/** "/chat/<slug>" for notifications about a chat (not calls), else null. */
function chatUrl(n: AppNotification): string | null {
  if (n.category === 'call') return null;
  const m = /^\/chat\/[^/?#]+/.exec(n.url ?? '');
  return m ? m[0] : null;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, MatButtonModule, MatIconModule, PageState, EmojiText],
  template: `
    <header class="page-header row">
      <h1>Notifications</h1>
      <span class="actions">
        <a mat-icon-button routerLink="/settings" aria-label="Notification settings">
          <mat-icon>settings</mat-icon>
        </a>
      </span>
    </header>

    @if (error()) {
      <app-page-state kind="error" title="Couldn't load notifications" (retry)="load()" />
    } @else if (items(); as list) {
      @if (!list.length) {
        <app-page-state kind="empty" icon="notifications" title="Nothing here yet">
          Reminders and club news will show up here.
        </app-page-state>
      } @else {
        @if (chatGroups().length) {
          <h2 class="section">Chats</h2>
          <ul class="list" role="list">
            @for (g of chatGroups(); track g.url) {
              <li>
                <button type="button" class="item unread" (click)="openGroup(g)">
                  <mat-icon class="icon" aria-hidden="true">{{ icon(g.latest.category) }}</mat-icon>
                  <span class="text">
                    <strong><app-emoji-text [value]="g.latest.title" /></strong>
                    @if (g.latest.body) {
                      <span class="body"><app-emoji-text [value]="g.latest.body" /></span>
                    }
                    <time class="muted">
                      {{ when(g.latest.created_at) }}
                      @if (g.items.length > 1) {
                        · {{ g.items.length - 1 }} more
                      }
                    </time>
                  </span>
                  @if (g.items.length > 1) {
                    <span class="count" [attr.aria-label]="g.items.length + ' unread'">
                      {{ g.items.length > 99 ? '99+' : g.items.length }}
                    </span>
                  } @else {
                    <span class="dot" aria-label="Unread"></span>
                  }
                </button>
              </li>
            }
          </ul>
          @if (others().length) {
            <h2 class="section">Everything else</h2>
          }
        }
        <ul class="list" role="list">
          @for (n of others(); track n.id) {
            <li>
              <button type="button" class="item" [class.unread]="isNew(n)" (click)="open(n)">
                <mat-icon class="icon" aria-hidden="true">{{ icon(n.category) }}</mat-icon>
                <span class="text">
                  <strong><app-emoji-text [value]="n.title" /></strong>
                  @if (n.body) {
                    <span class="body"><app-emoji-text [value]="n.body" /></span>
                  }
                  <time class="muted">{{ when(n.created_at) }}</time>
                </span>
                @if (isNew(n)) {
                  <span class="dot" aria-label="New"></span>
                }
              </button>
            </li>
          }
        </ul>
        @if (hasMore()) {
          <div class="more">
            <button mat-button type="button" (click)="loadMore()">Show older</button>
          </div>
        }
      }
    } @else {
      <app-page-state kind="loading" />
    }
  `,
  styles: `
    .row {
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .actions {
      display: flex;
      align-items: center;
    }
    .list {
      list-style: none;
      margin: 0;
      padding: 0;
      border: 1px solid var(--mat-sys-outline-variant);
      border-radius: 16px;
      overflow: hidden;
      background: var(--mat-sys-surface);
    }
    li + li {
      border-block-start: 1px solid var(--mat-sys-outline-variant);
    }
    .item {
      display: flex;
      align-items: flex-start;
      gap: 12px;
      inline-size: 100%;
      padding: 12px 16px;
      border: none;
      background: none;
      color: inherit;
      text-align: start;
      font: inherit;
      cursor: pointer;
    }
    .item:hover {
      background: var(--mat-sys-surface-container-low);
    }
    .item:focus-visible {
      outline: 2px solid var(--mat-sys-primary);
      outline-offset: -2px;
    }
    .item.unread {
      background: var(--mat-sys-surface-container);
    }
    .icon {
      color: var(--mat-sys-primary);
      flex: none;
    }
    .text {
      display: grid;
      gap: 2px;
      flex: 1;
    }
    .item:not(.unread) strong {
      font-weight: 500;
    }
    .body {
      font: var(--mat-sys-body-medium);
      color: var(--mat-sys-on-surface-variant);
    }
    time {
      font: var(--mat-sys-body-small);
    }
    .dot {
      inline-size: 10px;
      block-size: 10px;
      margin-block-start: 6px;
      border-radius: 50%;
      background: var(--mat-sys-primary);
      flex: none;
    }
    .section {
      margin: 16px 4px 8px;
      font: var(--mat-sys-title-small);
      color: var(--mat-sys-on-surface-variant);
    }
    .section:first-of-type {
      margin-block-start: 0;
    }
    .count {
      flex: none;
      min-inline-size: 22px;
      padding: 2px 6px;
      border-radius: 11px;
      background: var(--mat-sys-primary);
      color: var(--mat-sys-on-primary);
      font: var(--mat-sys-label-small);
      text-align: center;
    }
    .more {
      text-align: center;
      margin-block-start: 8px;
    }
  `,
})
export class NotificationsPage {
  private readonly data = inject(NotificationsData);
  private readonly notify = inject(NotifyService);
  private readonly router = inject(Router);
  private readonly auth = inject(AuthService);
  private readonly destroyed = inject(DestroyRef);
  private readonly generation = this.auth.generation();
  private readonly user = this.auth.user()?.id;
  protected readonly service = inject(NotificationService);

  private readonly list = signal<AppNotification[] | null>(null);
  protected readonly items = computed(() => (this.active() ? this.list() : null));
  protected readonly error = signal(false);
  protected readonly hasMore = signal(false);

  /** Unread notifications about chats, one row per chat, newest first: shown on top. */
  protected readonly chatGroups = computed((): ChatGroup[] => {
    const groups = new Map<string, ChatGroup>();
    for (const n of this.items() ?? []) {
      const url = chatUrl(n);
      if (!url || !this.isNew(n)) continue;
      const g = groups.get(url);
      if (g) g.items.push(n);
      else groups.set(url, { url, latest: n, items: [n] });
    }
    return [...groups.values()];
  });
  protected readonly others = computed(() => {
    const grouped = new Set(this.chatGroups().flatMap((g) => g.items.map((n) => n.id)));
    return (this.items() ?? []).filter((n) => !grouped.has(n.id));
  });

  constructor() {
    // Reload when something changes server-side (new notification, read elsewhere).
    effect(() => {
      this.service.version();
      untracked(() => void this.load());
    });
  }

  /** Unread when you opened the page: they stay highlighted for this visit. */
  private readonly fresh = signal<ReadonlySet<string>>(new Set());
  protected isNew(n: AppNotification): boolean {
    return !n.read_at || this.fresh().has(n.id);
  }

  private active(): boolean {
    return !!this.user && !this.destroyed.destroyed && this.generation === this.auth.generation();
  }

  async load(): Promise<void> {
    if (!this.user || !this.active()) return;
    try {
      const list = await this.data.list(this.user);
      if (!this.active()) return;
      // Opening Notifications marks everything read.
      const unread = list.filter((n) => !n.read_at).map((n) => n.id);
      if (unread.length) {
        this.fresh.update((s) => new Set([...s, ...unread]));
        this.service.clearUnread();
        void this.data.markAllRead(this.user).catch((e) => {
          if (this.active()) {
            console.warn(e);
            void this.service.refreshCount();
          }
        });
      }
      this.list.set(list);
      this.hasMore.set(list.length === 50);
      this.error.set(false);
    } catch (e) {
      if (!this.active()) return;
      console.error(e);
      if (!this.items()) this.error.set(true);
    }
  }

  async loadMore(): Promise<void> {
    const list = this.items();
    if (!this.user || !list?.length || !this.active()) return;
    try {
      const older = await this.data.list(this.user, 50, list[list.length - 1].created_at);
      if (!this.active() || list !== this.list()) return;
      this.list.set([...list, ...older]);
      this.hasMore.set(older.length === 50);
    } catch (e) {
      if (this.active()) this.notify.error(e);
    }
  }

  async open(n: AppNotification): Promise<void> {
    if (this.active() && n.url?.startsWith('/')) await this.router.navigateByUrl(n.url);
  }

  async openGroup(g: ChatGroup): Promise<void> {
    if (this.active()) await this.router.navigateByUrl(g.url);
  }

  protected icon(category: string): string {
    return CATEGORY_ICON[category] ?? 'notifications';
  }

  protected when(iso: string): string {
    const today = localDate(new Date(iso)) === localDate();
    return formatClubInstant(
      iso,
      today
        ? { hour: '2-digit', minute: '2-digit' }
        : { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' },
    );
  }
}
