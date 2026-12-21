import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { shortName } from '../../core/club.service';
import { Avatar } from '../../shared/ui/avatar';
import type { MemberRow } from '../members/members.data';
import { ScoresData, type Standing } from './scores.data';

const MEDAL = ['🥇', '🥈', '🥉'];

/** Home: this month's top 3 and my place. */
@Component({
  selector: 'app-top-month',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, Avatar],
  template: `
    @if (top().length) {
      <ol class="top">
        @for (t of top(); track t.s.user_id) {
          <li>
            <a [routerLink]="['/members', t.s.user_id]">
              <span class="medal" aria-hidden="true">{{ medal[t.s.rank - 1] }}</span>
              <app-avatar
                [path]="t.member?.profile?.avatar_path ?? null"
                [url]="t.member?.profile?.avatar_url ?? null"
                [name]="t.name"
                [size]="28"
              />
              <span class="name">{{ t.name }}</span>
              <span class="pts">{{ t.s.points }}</span>
            </a>
          </li>
        }
      </ol>
    } @else if (loaded()) {
      <p class="muted">No points yet this month. Go to a meet!</p>
    }
    @if (mine(); as m) {
      <p class="me">
        You're
        <strong>#{{ m.rank }}</strong>
        with {{ m.points }} {{ m.points === 1 ? 'point' : 'points' }} this month
      </p>
    }
  `,
  styles: `
    .top {
      margin: 0;
      padding: 0;
      list-style: none;
      display: grid;
      gap: 6px;
    }
    a {
      display: flex;
      align-items: center;
      gap: 8px;
      color: inherit;
      text-decoration: none;
    }
    .medal {
      inline-size: 22px;
      text-align: center;
    }
    .name {
      flex: 1;
      min-inline-size: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .pts {
      font: var(--mat-sys-title-small);
    }
    .me {
      margin: 10px 0 0;
      font: var(--mat-sys-body-small);
      color: var(--mat-sys-on-surface-variant);
    }
    .muted {
      margin: 0;
      color: var(--mat-sys-on-surface-variant);
    }
  `,
})
export class TopMonth {
  readonly clubId = input.required<string>();
  readonly members = input<MemberRow[]>([]);
  /** Bump to reload (e.g. pull to refresh). */
  readonly version = input(0);

  private readonly scores = inject(ScoresData);
  private readonly auth = inject(AuthService);
  protected readonly medal = MEDAL;
  private readonly standings = signal<Standing[]>([]);
  protected readonly loaded = signal(false);

  protected readonly top = computed(() => {
    const byId = new Map(this.members().map((m) => [m.user_id, m]));
    return this.standings()
      .filter((s) => s.points > 0 && s.rank <= 3)
      .slice(0, 3)
      .map((s) => {
        const member = byId.get(s.user_id) ?? null;
        return { s, member, name: member ? shortName(member.profile) : 'Member' };
      });
  });

  protected readonly mine = computed(() => {
    const me = this.auth.user()?.id;
    return this.standings().find((s) => s.user_id === me) ?? null;
  });

  constructor() {
    effect(() => {
      const clubId = this.clubId();
      this.version();
      void this.scores
        .leaderboard(clubId, 'month')
        .then((s) => this.standings.set(s))
        // Nice-to-have on Home: hide on failure.
        .catch(() => this.standings.set([]))
        .finally(() => this.loaded.set(true));
    });
  }
}
