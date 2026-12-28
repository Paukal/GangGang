import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatCardModule } from '@angular/material/card';
import { ClubService, displayName, shortName } from '../../core/club.service';
import { AuthService } from '../../core/auth.service';
import { Avatar } from '../../shared/ui/avatar';
import { PageState } from '../../shared/ui/page-state';
import { MembersData, type MemberRow } from '../members/members.data';
import { POINTS, ScoresData, streakBadges, type Period, type Standing } from './scores.data';
import { TitlesData, type MemberTitle, type TitleInfo } from './titles.data';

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

      @if (titleRows().length) {
        <h2 class="titles-head">Titles</h2>
        <p class="rule left">
          Each goes to whoever leads over the last 30 days and can be taken away. Updated every
          night.
        </p>
        <mat-card appearance="outlined">
          <ul class="titles">
            @for (t of titleRows(); track t.info.title) {
              <li [class.free]="!t.held">
                <span class="t-emoji" aria-hidden="true">{{ t.info.emoji }}</span>
                <span class="who">
                  <span class="name">{{ t.info.name }}</span>
                  <span class="muted">{{ t.held ? t.held.detail : t.info.how }}</span>
                </span>
                @if (t.held) {
                  <a class="holder" [routerLink]="['/members', t.held.user_id]">
                    <app-avatar
                      [path]="t.member?.profile?.avatar_path ?? null"
                      [url]="t.member?.profile?.avatar_url ?? null"
                      [name]="t.holderName"
                      [size]="28"
                    />
                    <span>{{ t.held.user_id === myId() ? 'You' : t.holderName }}</span>
                  </a>
                } @else {
                  <span class="muted">Up for grabs</span>
                }
              </li>
            }
          </ul>
        </mat-card>
      }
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
    .titles-head {
      margin: 24px 4px 4px;
      font: var(--mat-sys-title-medium);
    }
    .rule.left {
      margin: 0 4px 8px;
      text-align: start;
    }
    .titles {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .titles li {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 10px 16px;
    }
    .titles li + li {
      border-block-start: 1px solid var(--mat-sys-outline-variant);
    }
    .titles li.free {
      opacity: 0.7;
    }
    .t-emoji {
      flex: none;
      inline-size: 28px;
      text-align: center;
      font-size: 22px;
    }
    .holder {
      flex: none;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 2px;
      max-inline-size: 72px;
      color: inherit;
      text-decoration: none;
      font: var(--mat-sys-label-small);
      text-align: center;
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
  private readonly titlesData = inject(TitlesData);
  private readonly catalog = signal<TitleInfo[]>([]);
  private readonly held = signal<MemberTitle[]>([]);

  /** Held titles first (newest holder first), then the ones nobody has yet. */
  protected readonly titleRows = computed(() => {
    const byTitle = new Map(this.held().map((t) => [t.title, t]));
    const byId = new Map(this.members().map((m) => [m.user_id, m]));
    return this.catalog()
      .map((info) => {
        const held = byTitle.get(info.title) ?? null;
        const member = held ? (byId.get(held.user_id) ?? null) : null;
        return {
          info,
          held,
          member,
          holderName: member ? shortName(member.profile) : 'Member',
        };
      })
      .sort((a, b) => Number(!!b.held) - Number(!!a.held));
  });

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
    const clubId = this.club.clubId();
    if (clubId) {
      void this.titlesData.catalog().then(
        (c) => this.catalog.set(c),
        (e) => console.warn('Could not load titles', e),
      );
      void this.titlesData.forClub(clubId).then(
        (t) => this.held.set(t),
        (e) => console.warn('Could not load titles', e),
      );
    }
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
