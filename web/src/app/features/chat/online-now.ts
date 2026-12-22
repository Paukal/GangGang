import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatBottomSheet } from '@angular/material/bottom-sheet';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { ClubService, displayName, shortName } from '../../core/club.service';
import { PresenceService } from '../../core/presence.service';
import { Avatar } from '../../shared/ui/avatar';
import { MembersData, type MemberRow } from '../members/members.data';
import { OUT_ICON, OutService, type OutStatus } from '../out/out.service';
import { OutStartSheet } from '../out/out-start.sheet';
import { openOutViewer } from '../out/out-viewer.dialog';

/**
 * "Around now" at the top of the Chat tab: who's out or free right now (story ring; tap opens
 * it), then who's online (tap opens their profile). ＋ posts your own "I'm out / I'm free".
 */
@Component({
  selector: 'app-online-now',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, Avatar, MatIconModule],
  template: `
    <section aria-labelledby="around-title">
      <h2 id="around-title" class="muted">Around now</h2>
      <ul role="list">
        <li>
          <button type="button" class="item" (click)="post()">
            <span class="add" aria-hidden="true"><mat-icon>add</mat-icon></span>
            <span class="name">{{ myStatus() ? 'New' : "I'm out" }}</span>
            <span class="note">or free</span>
          </button>
        </li>
        @for (s of stories(); track s.id; let i = $index) {
          <li class="gg-pop" [style.--i]="i">
            <button type="button" class="item" [attr.aria-label]="label(s)" (click)="openStory(i)">
              <app-avatar
                [path]="member(s.user_id)?.profile?.avatar_path ?? null"
                [url]="member(s.user_id)?.profile?.avatar_url ?? null"
                [name]="full(s.user_id)"
                [size]="52"
                [presenceOf]="s.user_id"
                [agoLabel]="false"
              />
              <span class="name">{{ s.user_id === myId() ? 'You' : short(s.user_id) }}</span>
              <span class="note">
                {{ icon(s) }} {{ s.note || (s.mode === 'out' ? 'Out' : 'Free') }}
              </span>
            </button>
          </li>
        }
        @for (m of online(); track m.user_id; let i = $index) {
          <li class="gg-pop" [style.--i]="stories().length + i">
            <a
              class="item"
              [routerLink]="['/members', m.user_id]"
              [attr.aria-label]="full(m.user_id) + ', online'"
            >
              <app-avatar
                [path]="m.profile.avatar_path"
                [url]="m.profile.avatar_url"
                [name]="full(m.user_id)"
                [size]="52"
                [presenceOf]="m.user_id"
              />
              <span class="name">{{ short(m.user_id) }}</span>
              <span class="note">Online</span>
            </a>
          </li>
        }
        @for (m of phoneAround(); track m.user_id; let i = $index) {
          <li class="gg-pop" [style.--i]="stories().length + online().length + i">
            <a
              class="item"
              [routerLink]="['/members', m.user_id]"
              [attr.aria-label]="full(m.user_id) + ', phone connected recently'"
              [title]="phoneText(m.user_id)"
            >
              <app-avatar
                [path]="m.profile.avatar_path"
                [url]="m.profile.avatar_url"
                [name]="full(m.user_id)"
                [size]="52"
                [presenceOf]="m.user_id"
                [agoLabel]="false"
              />
              <span class="name">{{ short(m.user_id) }}</span>
              <span class="note">Phone</span>
            </a>
          </li>
        }
      </ul>
    </section>
  `,
  styles: `
    h2 {
      margin: 0 0 8px;
      font: var(--mat-sys-label-large);
    }
    ul {
      display: flex;
      gap: 12px;
      margin: 0 0 var(--online-now-gap, 16px);
      padding: 4px 4px 4px;
      list-style: none;
      overflow-x: auto;
      scrollbar-width: none;
    }
    .item {
      display: grid;
      justify-items: center;
      gap: 2px;
      inline-size: 64px;
      padding: 0;
      border: 0;
      background: none;
      color: inherit;
      font: inherit;
      text-decoration: none;
      cursor: pointer;
      app-avatar {
        margin-block-end: 2px;
      }
    }
    .add {
      display: grid;
      place-items: center;
      inline-size: 52px;
      block-size: 52px;
      margin-block-end: 2px;
      box-sizing: border-box;
      border-radius: 50%;
      border: 2px dashed var(--mat-sys-outline);
      color: var(--mat-sys-primary);
    }
    .name,
    .note {
      max-inline-size: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .name {
      font: var(--mat-sys-body-small);
    }
    .note {
      font: var(--mat-sys-label-small);
      color: var(--mat-sys-on-surface-variant);
    }
  `,
})
export class OnlineNow {
  private readonly club = inject(ClubService);
  private readonly presence = inject(PresenceService);
  private readonly membersData = inject(MembersData);
  private readonly outs = inject(OutService);
  private readonly dialog = inject(MatDialog);
  private readonly sheet = inject(MatBottomSheet);
  private readonly members = signal<MemberRow[]>([]);
  private readonly byId = computed(() => new Map(this.members().map((m) => [m.user_id, m])));

  protected readonly myId = computed(() => this.club.profile()?.id ?? null);
  protected readonly myStatus = computed(() => this.outs.byUser().get(this.myId() ?? '') ?? null);
  /** Out / free right now: mine first, then everyone else's, newest first. */
  protected readonly stories = computed(() => {
    const me = this.myId();
    const list = this.outs.active();
    return [...list.filter((s) => s.user_id === me), ...list.filter((s) => s.user_id !== me)];
  });
  /** Online now, not me and not already shown with a story. */
  protected readonly online = computed(() => {
    const me = this.myId();
    const online = this.presence.online();
    const withStory = this.outs.byUser();
    return this.members().filter(
      (m) => m.user_id !== me && online.has(m.user_id) && !withStory.has(m.user_id),
    );
  });

  /** Not in the app, but a notification reached their phone in the last 15 minutes. */
  protected readonly phoneAround = computed(() => {
    const me = this.myId();
    const withStory = this.outs.byUser();
    return this.members().filter(
      (m) =>
        m.user_id !== me && !withStory.has(m.user_id) && this.presence.isPhoneAround(m.user_id),
    );
  });

  protected phoneText(userId: string): string {
    return this.presence.reachableText(userId) ?? 'Phone connected recently';
  }

  constructor() {
    const clubId = this.club.clubId();
    if (clubId)
      this.membersData
        .list(clubId, ['active', 'paused'])
        .then((list) => this.members.set(list))
        .catch((e) => console.warn('Could not load members', e));
  }

  protected member(id: string): MemberRow | undefined {
    return this.byId().get(id);
  }
  protected full(id: string): string {
    const m = this.member(id);
    return m ? displayName(m.profile) : '';
  }
  protected short(id: string): string {
    const m = this.member(id);
    return m ? shortName(m.profile) : '';
  }
  protected icon(s: OutStatus): string {
    return OUT_ICON[s.mode as 'out' | 'free'] ?? '🍻';
  }
  protected label(s: OutStatus): string {
    const who = s.user_id === this.myId() ? 'You' : this.full(s.user_id);
    return `${who}: ${s.mode === 'out' ? "I'm out" : "I'm free"}${s.note ? ', ' + s.note : ''}`;
  }

  protected post(): void {
    this.sheet.open(OutStartSheet, { ariaLabel: "I'm out or I'm free" });
  }

  protected openStory(i: number): void {
    openOutViewer(this.dialog, { statuses: this.stories(), index: i, members: this.byId() });
  }
}
