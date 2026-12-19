import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ClubService, displayName, shortName } from '../../core/club.service';
import { PresenceService } from '../../core/presence.service';
import { Avatar } from '../../shared/ui/avatar';
import { MembersData, type MemberRow } from '../members/members.data';

/** Messenger-style row of members online right now (not you); tap opens their profile. */
@Component({
  selector: 'app-online-now',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, Avatar],
  template: `
    @if (people().length) {
      <section aria-label="Online now">
        <h2 class="muted">Online now</h2>
        <ul role="list">
          @for (m of people(); track m.user_id; let i = $index) {
            <li class="gg-pop" [style.--i]="i">
              <a [routerLink]="['/members', m.user_id]" [attr.aria-label]="full(m) + ', online'">
                <app-avatar
                  [path]="m.profile.avatar_path"
                  [url]="m.profile.avatar_url"
                  [name]="full(m)"
                  [size]="52"
                  [presenceOf]="m.user_id"
                />
                <span class="name">{{ short(m) }}</span>
              </a>
            </li>
          }
        </ul>
      </section>
    }
  `,
  styles: `
    h2 {
      margin: 0 0 8px;
      font: var(--mat-sys-label-large);
    }
    ul {
      display: flex;
      gap: 12px;
      margin: 0 0 16px;
      padding: 2px 2px 4px;
      list-style: none;
      overflow-x: auto;
      scrollbar-width: none;
    }
    a {
      display: grid;
      justify-items: center;
      gap: 4px;
      inline-size: 60px;
      color: inherit;
      text-decoration: none;
    }
    .name {
      max-inline-size: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font: var(--mat-sys-body-small);
    }
  `,
})
export class OnlineNow {
  private readonly club = inject(ClubService);
  private readonly presence = inject(PresenceService);
  private readonly membersData = inject(MembersData);
  private readonly members = signal<MemberRow[]>([]);

  protected readonly people = computed(() => {
    const me = this.club.profile()?.id;
    const online = this.presence.online();
    return this.members().filter((m) => m.user_id !== me && online.has(m.user_id));
  });
  protected readonly full = (m: MemberRow) => displayName(m.profile);
  protected readonly short = (m: MemberRow) => shortName(m.profile);

  constructor() {
    const clubId = this.club.clubId();
    if (clubId)
      this.membersData
        .list(clubId, ['active', 'paused'])
        .then((list) => this.members.set(list))
        .catch((e) => console.warn('Could not load members', e));
  }
}
