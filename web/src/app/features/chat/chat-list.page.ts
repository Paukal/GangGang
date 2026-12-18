import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { firstValueFrom } from 'rxjs';
import { ClubService } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { formatClubInstant, localDate } from '../../shared/time/club-time';
import { PageState } from '../../shared/ui/page-state';
import { ChannelSettingsDialog, type ChannelSettingsData } from './channel-settings.dialog';
import { expiryLabel, type Channel, type ChannelOverview } from './chat.data';
import { ChatService } from './chat.service';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, MatButtonModule, MatIconModule, PageState],
  template: `
    <header class="page-header row">
      <div>
        <h1>Chat</h1>
        <p class="muted">Messages are visible to club members only.</p>
      </div>
      @if (canCreate()) {
        <button mat-stroked-button type="button" (click)="create()">
          <mat-icon>add</mat-icon>
          Channel
        </button>
      }
    </header>

    @if (chat.error()) {
      <app-page-state kind="error" title="Couldn't load chat" (retry)="chat.refresh()" />
    } @else if (active(); as list) {
      <ul class="channels" role="list">
        @for (c of list; track c.id) {
          <li>
            <a
              [routerLink]="['/chat', c.slug]"
              class="channel"
              [class.unread]="c.unread && !quiet(c)"
            >
              <mat-icon class="kind" aria-hidden="true">{{ icon(c) }}</mat-icon>
              <span class="body">
                <span class="top">
                  <strong>{{ c.name }}</strong>
                  @if (c.muted) {
                    <mat-icon class="muted-icon" aria-label="Muted">notifications_off</mat-icon>
                  }
                  @if (c.expires_at) {
                    <mat-icon class="muted-icon" [attr.aria-label]="expiry(c)" [title]="expiry(c)">
                      timer
                    </mat-icon>
                  }
                  @if (c.last_message; as m) {
                    <span class="time muted">{{ time(m.created_at) }}</span>
                  }
                </span>
                <span class="preview muted">{{ preview(c) }}</span>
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
  `,
  styles: `
    .row {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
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
    .section {
      font: var(--mat-sys-title-small);
      margin: 24px 0 8px;
    }
  `,
})
export class ChatListPage {
  protected readonly chat = inject(ChatService);
  protected readonly club = inject(ClubService);
  private readonly notify = inject(NotifyService);
  private readonly router = inject(Router);
  private readonly dialog = inject(MatDialog);

  /** Any active member can create channels. */
  protected readonly canCreate = computed(() => this.club.membership()?.status === 'active');
  protected readonly active = computed(
    () => this.chat.channels()?.filter((c) => !c.is_archived) ?? null,
  );
  protected readonly archived = computed(
    () => this.chat.channels()?.filter((c) => c.is_archived) ?? [],
  );

  constructor() {
    void this.chat.refresh();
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
    const m = c.last_message;
    if (!m) return c.description || 'No messages yet';
    if (m.deleted) return 'Message deleted';
    // Photo-only messages have no text.
    const text = m.body || '📷 Photo';
    return m.kind === 'system' ? text : `${m.sender_first_name ?? 'Someone'}: ${text}`;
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
    if (!channel) return;
    try {
      await this.chat.refresh();
      await this.router.navigate(['/chat', channel.slug]);
    } catch (e) {
      this.notify.error(e);
    }
  }
}
