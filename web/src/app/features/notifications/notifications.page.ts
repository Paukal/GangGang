import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { NotifyService } from '../../core/notify.service';
import { formatClubInstant, localDate } from '../../shared/time/club-time';
import { PageState } from '../../shared/ui/page-state';
import { NotificationService } from './notification.service';
import { CATEGORY_ICON, NotificationsData, type AppNotification } from './notifications.data';

import { EmojiText } from '../emoji/emoji-text';
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, MatButtonModule, MatIconModule, PageState, EmojiText],
  template: `
    <header class="page-header row">
      <h1>Notifications</h1>
      <span class="actions">
        @if (service.unread()) {
          <button mat-button type="button" (click)="markAll()">Mark all read</button>
        }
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
        <ul class="list" role="list">
          @for (n of list; track n.id) {
            <li>
              <button type="button" class="item" [class.unread]="!n.read_at" (click)="open(n)">
                <mat-icon class="icon" aria-hidden="true">{{ icon(n.category) }}</mat-icon>
                <span class="text">
                  <strong><app-emoji-text [value]="n.title" /></strong>
                  @if (n.body) {
                    <span class="body"><app-emoji-text [value]="n.body" /></span>
                  }
                  <time class="muted">{{ when(n.created_at) }}</time>
                </span>
                @if (!n.read_at) {
                  <span class="dot" aria-label="Unread"></span>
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
  protected readonly service = inject(NotificationService);

  protected readonly items = signal<AppNotification[] | null>(null);
  protected readonly error = signal(false);
  protected readonly hasMore = signal(false);

  constructor() {
    // Reload when something changes server-side (new notification, read elsewhere).
    effect(() => {
      this.service.version();
      untracked(() => void this.load());
    });
  }

  async load(): Promise<void> {
    try {
      const list = await this.data.list();
      this.items.set(list);
      this.hasMore.set(list.length === 50);
      this.error.set(false);
    } catch (e) {
      console.error(e);
      if (!this.items()) this.error.set(true);
    }
  }

  async loadMore(): Promise<void> {
    const list = this.items();
    if (!list?.length) return;
    try {
      const older = await this.data.list(50, list[list.length - 1].created_at);
      this.items.set([...list, ...older]);
      this.hasMore.set(older.length === 50);
    } catch (e) {
      this.notify.error(e);
    }
  }

  async open(n: AppNotification): Promise<void> {
    if (!n.read_at) {
      this.items.update((l) => l?.map((x) => (x.id === n.id ? { ...x, read_at: 'now' } : x)) ?? l);
      this.service.unread.update((c) => Math.max(0, c - 1));
      void this.data.markRead([n.id]).catch((e) => console.warn(e));
    }
    if (n.url?.startsWith('/')) await this.router.navigateByUrl(n.url);
  }

  async markAll(): Promise<void> {
    try {
      await this.data.markRead();
      this.items.update((l) => l?.map((x) => ({ ...x, read_at: x.read_at ?? 'now' })) ?? l);
      this.service.unread.set(0);
    } catch (e) {
      this.notify.error(e);
    }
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
