import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { MatCardModule } from '@angular/material/card';
import { MatListModule } from '@angular/material/list';
import { ClubService, displayName } from '../../core/club.service';
import { Avatar } from '../../shared/ui/avatar';
import { PageState } from '../../shared/ui/page-state';
import { InvitePanel } from '../invitations/invite-panel';
import { MembersData, type MemberRow } from './members.data';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatCardModule, MatListModule, Avatar, PageState, InvitePanel],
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
        <mat-list>
          @for (m of list; track m.id) {
            <mat-list-item>
              <app-avatar
                matListItemAvatar
                [path]="m.profile.avatar_path"
                [url]="m.profile.avatar_url"
                [name]="name(m)"
              />
              <span matListItemTitle>{{ name(m) }}</span>
              <span matListItemLine class="muted">
                {{ m.role === 'admin' ? 'Administrator' : 'Member' }} · since {{ m.member_since }}
                @if (m.status === 'paused') {
                  · paused
                }
              </span>
            </mat-list-item>
          }
        </mat-list>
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
  `,
})
export class MembersPage {
  private readonly club = inject(ClubService);
  private readonly data = inject(MembersData);

  protected readonly members = signal<MemberRow[] | null>(null);
  protected readonly error = signal(false);
  protected readonly name = (m: MemberRow) => displayName(m.profile);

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
