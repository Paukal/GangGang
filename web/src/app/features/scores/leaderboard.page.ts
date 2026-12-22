import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatCardModule } from '@angular/material/card';
import { ClubService, displayName } from '../../core/club.service';
import { AuthService } from '../../core/auth.service';
import { Avatar } from '../../shared/ui/avatar';
import { PageState } from '../../shared/ui/page-state';
import { MembersData, type MemberRow } from '../members/members.data';
import { POINTS, ScoresData, streakBadges, type Period, type Standing } from './scores.data';

const MEDAL = ['🥇', '🥈', '🥉'];

interface Row {
  s: Standing;
  member: MemberRow | null;
  name: string;
  medal: string | null;
  counts: string;
  badges: string[];
}

/** Everyone ranked by points: all time, this month or this week. */
@Component({
  selector: 'app-leaderboard',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, MatButtonToggleModule, MatCardModule, Avatar, PageState],
  template: `
    <header class="page-header">
      <h1>Leaderboard</h1>
    </header>

    <mat-button-toggle-group
      class="tabs"
      aria-label="Period"
      hideSingleSelectionIndicator
      [value]="period()"
      (change)="pick($event.value)"
    >
      <mat-button-toggle value="all">All time</mat-button-toggle>
      <mat-button-toggle value="month">Month</mat-button-toggle>
      <mat-button-toggle value="week">Week</mat-button-toggle>
    </mat-button-toggle-group>

    @if (error()) {
      <app-page-state kind="error" title="Couldn't load the leaderboard" (retry)="load()" />
    } @else if (rows(); as list) {
      <mat-card appearance="outlined">
        <ol class="board">
          @for (r of list; track r.s.user_id) {
            <li [class.me]="r.s.user_id === myId()">
              <a class="row" [routerLink]="['/members', r.s.user_id]">
                <span class="rank" [attr.aria-label]="'Rank ' + r.s.rank">
                  {{ r.medal ?? r.s.rank }}
                </span>
                <app-avatar
                  [path]="r.member?.profile?.avatar_path ?? null"
                  [url]="r.member?.profile?.avatar_url ?? null"
                  [name]="r.name"
                  [size]="40"
                />
                <span class="who">
                  <span class="name">{{ r.s.user_id === myId() ? 'You' : r.name }}</span>
                  <span class="muted">{{ r.counts }}</span>
                  @for (b of r.badges; track b) {
                    <span class="badge">{{ b }}</span>
                  }
                </span>
                <span class="pts">
                  <strong>{{ r.s.points }}</strong>
                  <span class="muted">pts</span>
                </span>
              </a>
            </li>
          }
        </ol>
      </mat-card>
      <p class="rule">
        {{ points.attended }} per event attended · {{ points.organized }} per meet organized ·
        {{ points.failed }} per failed attempt (turns shorter than a week: 5 per event, 10 per meet,
        no penalty). Points are never reset; Month and Week show only what happened then.
      </p>
    } @else {
      <app-page-state kind="loading" />
    }
  `,
  styles: `
    .tabs {
      display: flex;
      inline-size: 100%;
      margin-block-end: 16px;
    }
    .tabs mat-button-toggle {
      flex: 1;
    }
    .board {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    li + li {
      border-block-start: 1px solid var(--mat-sys-outline-variant);
    }
    li.me {
      background: color-mix(in srgb, var(--mat-sys-primary) 8%, transparent);
    }
    .row {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 10px 16px;
      color: inherit;
      text-decoration: none;
    }
    .rank {
      flex: none;
      inline-size: 28px;
      text-align: center;
      font: var(--mat-sys-title-medium);
      font-size: 20px;
    }
    .who {
      flex: 1;
      min-inline-size: 0;
      display: flex;
      flex-direction: column;
    }
    .name {
      font: var(--mat-sys-title-small);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .muted {
      color: var(--mat-sys-on-surface-variant);
      font: var(--mat-sys-body-small);
    }
    .badge {
      font: var(--mat-sys-label-small);
      color: var(--mat-sys-tertiary);
    }
    .pts {
      flex: none;
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      line-height: 1.1;

      strong {
        font: var(--mat-sys-title-large);
        font-weight: 700;
      }
    }
    .rule {
      margin: 12px 4px 0;
      font: var(--mat-sys-body-small);
      color: var(--mat-sys-on-surface-variant);
      text-align: center;
    }
  `,
})
export class LeaderboardPage {
  private readonly club = inject(ClubService);
  private readonly auth = inject(AuthService);
  private readonly scores = inject(ScoresData);
  private readonly membersData = inject(MembersData);

  protected readonly points = POINTS;
  protected readonly period = signal<Period>('all');
  protected readonly myId = computed(() => this.auth.user()?.id ?? null);
  private readonly standings = signal<Standing[] | null>(null);
  private readonly members = signal<MemberRow[]>([]);
  protected readonly error = signal(false);

  protected readonly rows = computed<Row[] | null>(() => {
    const list = this.standings();
    if (!list) return null;
    const byId = new Map(this.members().map((m) => [m.user_id, m]));
    return list.map((s) => {
      const member = byId.get(s.user_id) ?? null;
      return {
        s,
        member,
        name: member ? displayName(member.profile) : 'Member',
        medal: s.points > 0 && s.rank <= 3 ? MEDAL[s.rank - 1] : null,
        counts: `${s.attended} attended · ${s.organized} organized${s.failed ? ` · ${s.failed} failed` : ''}`,
        badges: streakBadges(s),
      };
    });
  });

  constructor() {
    void this.load();
  }

  protected pick(p: Period): void {
    this.period.set(p);
    void this.load();
  }

  async load(): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId) return;
    const period = this.period();
    this.error.set(false);
    this.standings.set(null);
    try {
      const [standings, members] = await Promise.all([
        this.scores.leaderboard(clubId, period),
        this.members().length
          ? Promise.resolve(this.members())
          : this.membersData.list(clubId, ['active', 'paused']),
      ]);
      if (period !== this.period()) return;
      this.members.set(members);
      // Streaks are all-time, so keep them on every tab.
      this.standings.set(standings);
    } catch (e) {
      console.error(e);
      this.error.set(true);
    }
  }
}
