import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { RouterLink } from '@angular/router';
import { openPointsHistory } from './points-history.dialog';
import { ClubService } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { openScoreEdit } from './score-edit.dialog';
import { POINTS, ScoresData, streakBadges, type Standing } from './scores.data';

const R = 52;
const CIRC = 2 * Math.PI * R;

interface Slice {
  key: 'attended' | 'organized' | 'failed';
  label: string;
  value: number;
  dash: string;
  offset: number;
}

/** A member's points: ring chart of attended / organized / failed, total in the middle. */
@Component({
  selector: 'app-score-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatCardModule, MatButtonModule, MatIconModule, RouterLink],
  template: `
    <mat-card appearance="outlined">
      <mat-card-header class="head">
        <mat-card-title>
          Points
          @if (score(); as s) {
            @if (s.points > 0) {
              <span class="rank">#{{ s.rank }} of {{ of() }}</span>
            }
          }
        </mat-card-title>
        @if (club.isAdmin() && score()) {
          <button mat-button type="button" (click)="edit()">
            <mat-icon>edit</mat-icon>
            Edit
          </button>
        }
      </mat-card-header>
      <mat-card-content>
        @if (score(); as s) {
          <div class="body">
            <div class="ring">
              <svg viewBox="0 0 128 128" role="img" [attr.aria-label]="summary()">
                <circle class="track" cx="64" cy="64" [attr.r]="r" />
                @for (sl of slices(); track sl.key) {
                  <circle
                    class="slice"
                    [class]="sl.key"
                    cx="64"
                    cy="64"
                    [attr.r]="r"
                    [attr.stroke-dasharray]="sl.dash"
                    [attr.stroke-dashoffset]="sl.offset"
                  />
                }
              </svg>
              <div class="center" aria-hidden="true">
                <strong>{{ s.points }}</strong>
                <span>points</span>
              </div>
            </div>
            <ul class="legend">
              <li>
                <span class="dot attended"></span>
                <span class="grow">Attended</span>
                <strong>{{ s.attended }}</strong>
              </li>
              <li>
                <span class="dot organized"></span>
                <span class="grow">Organized</span>
                <strong>{{ s.organized }}</strong>
              </li>
              <li>
                <span class="dot failed"></span>
                <span class="grow">Failed</span>
                <strong>{{ s.failed }}</strong>
              </li>
            </ul>
          </div>
          @if (badges().length) {
            <p class="badges">
              @for (b of badges(); track b) {
                <span>{{ b }}</span>
              }
            </p>
          }
          <p class="rule">
            {{ points.attended }} per event attended · {{ points.organized }} per meet organized ·
            {{ points.failed }} per failed attempt (short turns: 5 and 10, no penalty) · +{{
              points.photo
            }}
            for event photos within 48 h
          </p>
        } @else if (failed()) {
          <p class="muted">Couldn't load the points.</p>
        } @else {
          <p class="muted">Loading…</p>
        }
      </mat-card-content>
      @if (score()) {
        <mat-card-actions>
          <button mat-button type="button" (click)="history()">History</button>
          <a mat-button routerLink="/leaderboard">Leaderboard</a>
        </mat-card-actions>
      }
    </mat-card>
  `,
  styles: `
    .head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding-block-end: 4px;
    }
    // Ring on the left, numbers on the right, even on narrow phones.
    .body {
      display: flex;
      align-items: center;
      gap: 16px;
    }
    .ring {
      position: relative;
      flex: none;
      inline-size: 104px;
      block-size: 104px;
    }
    svg {
      display: block;
      inline-size: 100%;
      block-size: 100%;
      transform: rotate(-90deg);
    }
    circle {
      fill: none;
      stroke-width: 14;
    }
    .track {
      stroke: var(--mat-sys-surface-container-highest);
    }
    .slice {
      transition: stroke-dasharray 0.4s ease;
    }
    .attended {
      stroke: var(--mat-sys-primary);
      background: var(--mat-sys-primary);
    }
    .organized {
      stroke: var(--mat-sys-tertiary);
      background: var(--mat-sys-tertiary);
    }
    .failed {
      stroke: var(--mat-sys-error);
      background: var(--mat-sys-error);
    }
    .center {
      position: absolute;
      inset: 0;
      display: grid;
      place-content: center;
      text-align: center;

      strong {
        font: var(--mat-sys-headline-small);
        font-weight: 700;
        line-height: 1;
      }
      span {
        font: var(--mat-sys-label-small);
        color: var(--mat-sys-on-surface-variant);
      }
    }
    .legend {
      flex: 1;
      min-inline-size: 0;
      margin: 0;
      padding: 0;
      list-style: none;
      display: grid;
      gap: 8px;

      li {
        display: flex;
        align-items: center;
        gap: 8px;
      }
    }
    .dot {
      flex: none;
      inline-size: 10px;
      block-size: 10px;
      border-radius: 50%;
    }
    .grow {
      flex: 1;
      min-inline-size: 0;
    }
    .rank {
      margin-inline-start: 8px;
      font: var(--mat-sys-label-large);
      color: var(--mat-sys-primary);
    }
    .badges {
      display: flex;
      flex-wrap: wrap;
      justify-content: center;
      gap: 4px 12px;
      margin: 12px 0 0;
      font: var(--mat-sys-label-medium);
      color: var(--mat-sys-tertiary);
    }
    .rule {
      margin: 12px 0 0;
      font: var(--mat-sys-body-small);
      color: var(--mat-sys-on-surface-variant);
      text-align: center;
    }
  `,
})
export class ScoreCard {
  readonly userId = input.required<string>();
  readonly name = input('');

  protected readonly club = inject(ClubService);
  private readonly data = inject(ScoresData);
  private readonly dialog = inject(MatDialog);
  private readonly notify = inject(NotifyService);

  protected readonly r = R;
  protected readonly points = POINTS;
  protected readonly score = signal<Standing | null>(null);
  /** How many members are ranked. */
  protected readonly of = signal(0);
  protected readonly badges = computed(() => {
    const s = this.score();
    return s ? streakBadges(s) : [];
  });
  protected readonly failed = signal(false);

  /** Ring slices sized by the three counts; empty ring when they're all 0. */
  protected readonly slices = computed<Slice[]>(() => {
    const s = this.score();
    if (!s) return [];
    const parts = [
      { key: 'attended' as const, label: 'Attended', value: s.attended },
      { key: 'organized' as const, label: 'Organized', value: s.organized },
      { key: 'failed' as const, label: 'Failed', value: s.failed },
    ];
    const total = parts.reduce((n, p) => n + p.value, 0);
    if (!total) return [];
    let start = 0;
    return parts
      .filter((p) => p.value > 0)
      .map((p) => {
        const len = (p.value / total) * CIRC;
        // A small gap between slices, unless there's only one.
        const gap = p.value === total ? 0 : 2;
        const slice = { ...p, dash: `${Math.max(len - gap, 0.5)} ${CIRC}`, offset: -start };
        start += len;
        return slice;
      });
  });

  protected readonly summary = computed(() => {
    const s = this.score();
    return s
      ? `${s.points} points: attended ${s.attended}, organized ${s.organized}, failed ${s.failed}`
      : '';
  });

  constructor() {
    effect(() => {
      const id = this.userId();
      untracked(() => void this.load(id));
    });
  }

  private async load(userId: string): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId) return;
    this.failed.set(false);
    try {
      const { standing, of } = await this.data.forMember(clubId, userId);
      if (userId !== this.userId()) return;
      this.score.set(standing);
      this.of.set(of);
    } catch (e) {
      console.error(e);
      this.failed.set(true);
    }
  }

  protected history(): void {
    const clubId = this.club.clubId();
    if (!clubId) return;
    openPointsHistory(this.dialog, {
      clubId,
      userId: this.userId(),
      name: this.name() || 'Member',
    });
  }

  protected async edit(): Promise<void> {
    const s = this.score();
    const clubId = this.club.clubId();
    if (!s || !clubId) return;
    const result = await openScoreEdit(this.dialog, { name: this.name() || 'Member', score: s });
    if (!result) return;
    try {
      await this.data.set(clubId, s.user_id, result, result.reason);
      this.notify.success('Score saved');
      await this.load(s.user_id);
    } catch (e) {
      this.notify.error(e, 'Could not save the score.');
    }
  }
}
