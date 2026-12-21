import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { NotifyService } from '../../core/notify.service';
import { ChatData } from '../chat/chat.data';
import { MatCardModule } from '@angular/material/card';
import { MatListModule } from '@angular/material/list';
import { MatMenuModule } from '@angular/material/menu';
import { CallService } from '../calls/call.service';
import { ChatService } from '../chat/chat.service';
import { ClubService, displayName } from '../../core/club.service';
import { PresenceService, activeLabel } from '../../core/presence.service';
import { Avatar } from '../../shared/ui/avatar';
import { PageState } from '../../shared/ui/page-state';
import { InvitePanel } from '../invitations/invite-panel';
import { MembersData, type MemberRow } from './members.data';

import { StoryTap } from '../out/story-tap';
import { ScoresData } from '../scores/scores.data';
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatMenuModule,
    StoryTap,
    RouterLink,
    MatButtonModule,
    MatCardModule,
    MatIconModule,
    MatListModule,
    Avatar,
    PageState,
    InvitePanel,
  ],
  template: `
    @if (chatMode) {
      <a mat-button routerLink="/chat" class="back">
        <mat-icon>arrow_back</mat-icon>
        Chat
      </a>
    }
    <header class="page-header">
      <h1>Members</h1>
      @if (members(); as list) {
        <p class="muted">{{ list.length }} members</p>
      }
    </header>

    @if (error()) {
      <app-page-state kind="error" title="Couldn't load members" (retry)="load()">
        Check your connection.
      </app-page-state>
    } @else if (members(); as list) {
      @if (chatMode) {
        <!-- From the Chat tab: each row opens the profile; Message opens a private chat. -->
        <mat-card appearance="outlined">
          <ul class="people">
            @for (m of list; track m.id) {
              <li>
                <a class="who" [routerLink]="['/members', m.user_id]">
                  <app-avatar
                    [appStoryTap]="m.user_id"
                    [path]="m.profile.avatar_path"
                    [url]="m.profile.avatar_url"
                    [name]="name(m)"
                    [presenceOf]="m.user_id"
                    [agoLabel]="false"
                  />
                  <span class="lines">
                    <span class="title">
                      {{ name(m) }}
                      @if (points().get(m.user_id); as p) {
                        <span class="pts">{{ p }} pts</span>
                      }
                    </span>
                    @if (active(m); as a) {
                      <!-- prettier-ignore -->
                      <span class="muted small" [class.now]="presence.isOnline(m.user_id)">{{ a }}</span>
                    }
                  </span>
                </a>
                @if (m.user_id !== me() && m.status === 'active') {
                  <span class="acts">
                    <button
                      mat-stroked-button
                      type="button"
                      class="msg"
                      [disabled]="opening() === m.user_id"
                      [attr.aria-label]="'Message ' + name(m)"
                      (click)="message(m)"
                    >
                      <mat-icon>chat_bubble</mat-icon>
                      Message
                    </button>
                    <button
                      mat-stroked-button
                      type="button"
                      class="msg"
                      [matMenuTriggerFor]="callMenu"
                      [matMenuTriggerData]="{ m }"
                      [disabled]="opening() === m.user_id || !!calls.call()"
                      [attr.aria-label]="'Call ' + name(m)"
                    >
                      <mat-icon>call</mat-icon>
                      Call
                    </button>
                  </span>
                }
              </li>
            }
          </ul>
        </mat-card>
        <mat-menu #callMenu="matMenu">
          <ng-template matMenuContent let-m="m">
            <button mat-menu-item type="button" (click)="call(m, false)">
              <mat-icon>call</mat-icon>
              Voice call
            </button>
            <button mat-menu-item type="button" (click)="call(m, true)">
              <mat-icon>videocam</mat-icon>
              Video call
            </button>
          </ng-template>
        </mat-menu>
      } @else {
        <mat-card appearance="outlined">
          <mat-nav-list>
            @for (m of list; track m.id) {
              <a mat-list-item [routerLink]="['/members', m.user_id]">
                <app-avatar
                  matListItemAvatar
                  [appStoryTap]="m.user_id"
                  [path]="m.profile.avatar_path"
                  [url]="m.profile.avatar_url"
                  [name]="name(m)"
                  [presenceOf]="m.user_id"
                  [agoLabel]="false"
                />
                <span matListItemTitle>
                  {{ name(m) }}
                  @if (points().get(m.user_id); as p) {
                    <span class="pts">{{ p }} pts</span>
                  }
                </span>
                <!-- prettier-ignore -->
                <span matListItemLine class="muted">{{ m.role === 'admin' ? 'Administrator' : 'Member' }} · since {{ m.member_since }}{{ m.status === 'paused' ? ' · paused' : '' }}</span>
                @if (active(m); as a) {
                  <!-- prettier-ignore -->
                  <span matListItemLine class="muted" [class.now]="presence.isOnline(m.user_id)">{{ a }}</span>
                }
              </a>
            }
          </mat-nav-list>
        </mat-card>
      }
    } @else {
      <app-page-state kind="loading" />
    }

    @if (!chatMode) {
      <app-invite-panel />
    }
  `,
  styles: `
    app-invite-panel {
      display: block;
      margin-block-start: 16px;
    }
    .now {
      color: var(--mat-sys-primary);
    }
    .back {
      margin-inline-start: -12px;
    }
    .people {
      list-style: none;
      margin: 0;
      padding: 4px 0;
    }
    .people li {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      padding: 8px 16px;
    }
    .people li + li {
      border-block-start: 1px solid var(--mat-sys-outline-variant);
    }
    .who {
      display: flex;
      align-items: center;
      gap: 12px;
      flex: 1 1 140px;
      min-inline-size: 0;
      color: inherit;
      text-decoration: none;
    }
    .lines {
      display: flex;
      flex-direction: column;
      min-inline-size: 0;
    }
    .title {
      font: var(--mat-sys-body-large);
      overflow-wrap: break-word;
    }
    .small {
      font: var(--mat-sys-body-small);
    }
    .pts {
      margin-inline-start: 6px;
      padding: 1px 6px;
      border-radius: 8px;
      font: var(--mat-sys-label-small);
      background: var(--mat-sys-secondary-container);
      color: var(--mat-sys-on-secondary-container);
      vertical-align: middle;
    }
    .acts {
      display: flex;
      gap: 8px;
      margin-inline-start: auto;
    }
    .msg {
      flex-shrink: 0;
      --mat-button-outlined-container-height: 36px;
      --mat-button-outlined-horizontal-padding: 14px;
      --mat-button-outlined-icon-spacing: 6px;
      --mat-button-outlined-label-text-size: 13px;
    }
    .msg mat-icon {
      font-size: 18px;
      inline-size: 18px;
      block-size: 18px;
      // Material pulls icons left; undo it so both sides have equal space, and drop the
      // bubble 1px so its square (not the tail) centres on the text.
      margin-inline-start: 0;
      position: relative;
      inset-block-start: 1px;
    }
  `,
})
export class MembersPage {
  private readonly club = inject(ClubService);
  private readonly data = inject(MembersData);

  private readonly chat = inject(ChatData);
  private readonly router = inject(Router);
  private readonly notify = inject(NotifyService);
  /** Opened from the Chat tab (route data): Message buttons, no invite panel. */
  protected readonly chatMode = !!inject(ActivatedRoute).snapshot.data['chat'];
  protected readonly me = () => this.club.membership()?.user_id ?? null;
  protected readonly opening = signal<string | null>(null);

  protected readonly members = signal<MemberRow[] | null>(null);
  /** All-time points by member (only shown when above 0). */
  protected readonly points = signal(new Map<string, number>());
  private readonly scores = inject(ScoresData);
  protected readonly error = signal(false);
  protected readonly presence = inject(PresenceService);
  protected readonly name = (m: MemberRow) => displayName(m.profile);
  protected readonly active = (m: MemberRow) =>
    this.presence.activeText(m.user_id) ??
    activeLabel(this.presence.isOnline(m.user_id), m.profile.last_seen_at, this.presence.now());

  constructor() {
    void this.load();
  }

  protected readonly calls = inject(CallService);
  private readonly chatService = inject(ChatService);

  protected async call(m: MemberRow, video: boolean): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId) return;
    this.opening.set(m.user_id);
    try {
      const channel = await this.chat.openDirect(clubId, m.user_id);
      // A brand-new private chat isn't in the chat list yet; the call needs it to ring.
      if (!this.chatService.channels()?.some((c) => c.id === channel.id)) {
        await this.chatService.refresh();
      }
      await this.router.navigate(['/chat', channel.slug]);
      void this.calls.start(channel.id, video, this.name(m));
    } catch (e) {
      this.notify.error(e, 'Could not start the call.');
    } finally {
      this.opening.set(null);
    }
  }

  protected async message(m: MemberRow): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId) return;
    this.opening.set(m.user_id);
    try {
      const channel = await this.chat.openDirect(clubId, m.user_id);
      await this.router.navigate(['/chat', channel.slug]);
    } catch (e) {
      this.notify.error(e, 'Could not open the chat.');
    } finally {
      this.opening.set(null);
    }
  }

  async load(): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId) return;
    this.error.set(false);
    try {
      this.members.set(await this.data.list(clubId, ['active', 'paused']));
      // Points are extra: the list works without them.
      void this.scores
        .forClub(clubId)
        .then((all) => this.points.set(new Map(all.map((s) => [s.user_id, s.points]))))
        .catch(() => undefined);
    } catch {
      this.error.set(true);
    }
  }
}
