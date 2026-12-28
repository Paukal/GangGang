import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { formatDate, localDate } from '../../shared/time/club-time';
import { POINTS, ScoresData, type PointsEntry } from './scores.data';

export interface PointsHistoryData {
  clubId: string;
  userId: string;
  name: string;
}

const LABEL: Record<PointsEntry['kind'], string> = {
  attended: 'Attended',
  organized: 'Organized',
  failed: 'Failed to organize',
  photo: 'Event photos',
  edit: "Edited someone's message",
  nickname: 'Nickname change',
  gamble: 'Gamble surprise',
};
const ICON: Record<PointsEntry['kind'], string> = {
  attended: 'how_to_reg',
  organized: 'star',
  failed: 'event_busy',
  photo: 'photo_camera',
  edit: 'edit',
  nickname: 'badge',
  gamble: 'casino',
};

/** Every change to a member's points, with the reason. */
@Component({
  selector: 'app-points-history',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatDialogModule, MatButtonModule, MatIconModule],
  template: `
    <h2 mat-dialog-title>{{ data.name }}: points history</h2>
    <mat-dialog-content>
      @if (rows(); as list) {
        @if (list.length) {
          <ul role="list">
            @for (r of list; track r.id) {
              <li>
                <mat-icon aria-hidden="true" [class]="r.kind">{{ icon[r.kind] }}</mat-icon>
                <span class="text">
                  <strong>{{ label[r.kind] }}</strong>
                  <span class="muted">
                    {{ r.source === 'admin' ? 'Admin: ' : '' }}{{ r.reason || '' }} ·
                    {{ when(r.created_at) }}
                  </span>
                </span>
                <span class="pts" [class.neg]="points(r) < 0">
                  {{ points(r) > 0 ? '+' : '' }}{{ points(r) }}
                </span>
              </li>
            }
          </ul>
        } @else {
          <p class="muted">No points yet.</p>
        }
      } @else if (failed()) {
        <p class="muted">Couldn't load the history.</p>
      } @else {
        <p class="muted">Loading…</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" mat-dialog-close>Close</button>
    </mat-dialog-actions>
  `,
  styles: `
    ul {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    li {
      display: flex;
      align-items: center;
      gap: 12px;
      padding-block: 8px;
    }
    li + li {
      border-block-start: 1px solid var(--mat-sys-outline-variant);
    }
    .text {
      flex: 1;
      min-inline-size: 0;
      display: flex;
      flex-direction: column;
    }
    .muted {
      color: var(--mat-sys-on-surface-variant);
      font: var(--mat-sys-body-small);
    }
    .pts {
      font: var(--mat-sys-title-small);
      color: var(--mat-sys-primary);
    }
    .pts.neg {
      color: var(--mat-sys-error);
    }
    mat-icon.attended {
      color: var(--mat-sys-primary);
    }
    mat-icon.organized {
      color: var(--mat-sys-tertiary);
    }
    mat-icon.failed {
      color: var(--mat-sys-error);
    }
  `,
})
export class PointsHistoryDialog {
  protected readonly data = inject<PointsHistoryData>(MAT_DIALOG_DATA);
  private readonly scores = inject(ScoresData);
  protected readonly rows = signal<PointsEntry[] | null>(null);
  protected readonly failed = signal(false);
  protected readonly label = LABEL;
  protected readonly icon = ICON;

  constructor() {
    this.scores
      .history(this.data.clubId, this.data.userId)
      .then((r) => this.rows.set(r))
      .catch(() => this.failed.set(true));
  }

  /** Points this change is worth (an admin may take some back: negative counts). */
  protected points(r: PointsEntry): number {
    const each = r.points ?? Math.abs(POINTS[r.kind]);
    return (r.kind === 'failed' ? -each : each) * r.delta;
  }

  protected when(iso: string): string {
    return formatDate(localDate(new Date(iso)));
  }
}

export function openPointsHistory(dialog: MatDialog, data: PointsHistoryData): void {
  dialog.open(PointsHistoryDialog, { data, width: '440px', maxWidth: '94vw', autoFocus: false });
}
