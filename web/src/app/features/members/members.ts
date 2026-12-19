import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatCardModule } from '@angular/material/card';
import { MatListModule } from '@angular/material/list';
import { ClubService, displayName } from '../../core/club.service';
import { PresenceService, activeLabel } from '../../core/presence.service';
import { Avatar } from '../../shared/ui/avatar';
import { PageState } from '../../shared/ui/page-state';
import { InvitePanel } from '../invitations/invite-panel';
import { MembersData, type MemberRow } from './members.data';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, MatCardModule, MatListModule, Avatar, PageState, InvitePanel],
  template: `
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
      <mat-card appearance="outlined">
        <mat-nav-list>
          @for (m of list; track m.id) {
            <a mat-list-item [routerLink]="['/members', m.user_id]">
              <app-avatar
                matListItemAvatar
                [path]="m.profile.avatar_path"
                [url]="m.profile.avatar_url"
                [name]="name(m)"
                [presenceOf]="m.user_id"
              />
              <span matListItemTitle>{{ name(m) }}</span>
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
    } @else {
      <app-page-state kind="loading" />
    }

    <app-invite-panel />
  `,
  styles: `
    app-invite-panel {
      display: block;
      margin-block-start: 16px;
    }
    .now {
      color: var(--mat-sys-primary);
    }
  `,
})
export class MembersPage {
  private readonly club = inject(ClubService);
  private readonly data = inject(MembersData);

  protected readonly members = signal<MemberRow[] | null>(null);
  protected readonly error = signal(false);
  protected readonly presence = inject(PresenceService);
  protected readonly name = (m: MemberRow) => displayName(m.profile);
  protected readonly active = (m: MemberRow) =>
    this.presence.activeText(m.user_id) ??
    activeLabel(this.presence.isOnline(m.user_id), m.profile.last_seen_at, this.presence.now());

  constructor() {
    void this.load();
  }

  async load(): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId) return;
    this.error.set(false);
    try {
      this.members.set(await this.data.list(clubId, ['active', 'paused']));
    } catch {
      this.error.set(true);
    }
  }
}
