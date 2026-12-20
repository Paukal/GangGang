import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { ClubService, displayName } from '../../core/club.service';
import { ShareService, type Shared } from '../../core/share.service';
import { Avatar } from '../../shared/ui/avatar';
import { PageState } from '../../shared/ui/page-state';
import { MembersData, type MemberRow } from '../members/members.data';
import type { ChannelOverview } from './chat.data';
import { ChatService } from './chat.service';

/** "Share → GangGang" from another app: pick the chat it goes to. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, MatButtonModule, MatIconModule, Avatar, PageState],
  template: `
    <header class="page-header">
      <h1>Share to a chat</h1>
    </header>
    @if (loading()) {
      <app-page-state kind="loading" />
    } @else if (!shared()) {
      <app-page-state kind="empty" icon="share" title="Nothing to share">
        Share a photo, video or link from another app and pick GangGang.
      </app-page-state>
      <a mat-button routerLink="/chat">Go to Chat</a>
    } @else {
      @let s = shared()!;
      <div class="preview">
        @for (u of previews(); track u.url) {
          @if (u.video) {
            <video [src]="u.url" muted playsinline aria-label="Shared video"></video>
          } @else {
            <img [src]="u.url" alt="Shared photo" />
          }
        }
        @if (s.text) {
          <p class="text">{{ s.text }}</p>
        }
      </div>
      <p class="muted">You can add a message before sending.</p>
      <ul class="chats">
        @for (c of chats(); track c.id) {
          <li>
            <button type="button" class="chat" (click)="pick(c.slug)">
              @if (c.peer; as p) {
                <app-avatar
                  [path]="p.profile.avatar_path"
                  [url]="p.profile.avatar_url"
                  [name]="c.name"
                  [size]="40"
                />
              } @else {
                <app-avatar [path]="c.photo" [name]="c.name" [size]="40" />
              }
              <span class="name">{{ c.name }}</span>
              <mat-icon aria-hidden="true">chevron_right</mat-icon>
            </button>
          </li>
        }
      </ul>
    }
  `,
  styles: `
    .preview {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-block-end: 8px;
    }
    img,
    video {
      inline-size: 120px;
      block-size: 120px;
      object-fit: cover;
      border-radius: 12px;
      background: var(--mat-sys-surface-container);
    }
    .text {
      flex-basis: 100%;
      margin: 0;
      padding: 10px 14px;
      border-radius: 14px;
      background: var(--mat-sys-surface-container);
      overflow-wrap: anywhere;
      white-space: pre-line;
    }
    .muted {
      color: var(--mat-sys-on-surface-variant);
    }
    .chats {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .chat {
      display: flex;
      align-items: center;
      gap: 12px;
      inline-size: 100%;
      padding: 8px 4px;
      border: 0;
      border-radius: 12px;
      background: none;
      color: inherit;
      font: var(--mat-sys-body-large);
      text-align: start;
      cursor: pointer;
    }
    .chat:hover,
    .chat:focus-visible {
      background: var(--mat-sys-surface-container);
      outline: 0;
    }
    .name {
      flex: 1;
      min-inline-size: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  `,
})
export class SharePage {
  private readonly share = inject(ShareService);
  private readonly chat = inject(ChatService);
  private readonly club = inject(ClubService);
  private readonly router = inject(Router);

  protected readonly loading = signal(true);
  protected readonly shared = signal<Shared | null>(null);
  private readonly members = signal<MemberRow[]>([]);

  protected readonly previews = computed(() =>
    (this.shared()?.files ?? []).map((f) => ({
      url: URL.createObjectURL(f),
      video: f.type.startsWith('video/'),
    })),
  );

  /** Channels first, then private chats, newest activity first. */
  protected readonly chats = computed(() => {
    const byId = new Map(this.members().map((m) => [m.user_id, m]));
    const list = (this.chat.channels() ?? []).filter(
      (c) => !c.is_archived && (c.kind !== 'announcements' || this.club.isAdmin()),
    );
    const recent = (c: ChannelOverview) => c.last_message?.created_at ?? '';
    return [
      ...list.filter((c) => c.kind !== 'direct').sort((a, b) => a.position - b.position),
      ...list.filter((c) => c.kind === 'direct').sort((a, b) => recent(b).localeCompare(recent(a))),
    ].map((c) => {
      const peer = c.peer_id ? (byId.get(c.peer_id) ?? null) : null;
      return {
        id: c.id,
        slug: c.slug,
        photo: c.photo_path,
        peer,
        name: c.kind === 'direct' ? (peer ? displayName(peer.profile) : 'Former member') : c.name,
      };
    });
  });

  constructor() {
    void this.load();
  }

  private readonly membersData = inject(MembersData);

  private async load(): Promise<void> {
    const clubId = this.club.clubId();
    if (clubId)
      this.membersData
        .list(clubId, ['active', 'paused', 'former'])
        .then((m) => this.members.set(m))
        .catch(() => undefined);
    const [shared] = await Promise.all([this.share.readIncoming(), this.chat.refresh()]);
    this.shared.set(shared);
    this.loading.set(false);
  }

  protected pick(slug: string): void {
    const s = this.shared();
    if (!s) return;
    this.share.give(s);
    void this.router.navigate(['/chat', slug], { replaceUrl: true });
  }
}
