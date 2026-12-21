import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import {
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogModule,
  MatDialogRef,
} from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { firstValueFrom } from 'rxjs';
import { displayName } from '../../core/club.service';
import { Avatar } from '../../shared/ui/avatar';
import type { MemberRow } from '../members/members.data';

export interface ConfirmAttendanceData {
  title: string;
  members: MemberRow[];
  /** Ticked at the start: people who checked in or said they're going. */
  preselected: string[];
}

/** "Who came?": the organizer ticks who was there. Returns the ticked ids, or null. */
@Component({
  selector: 'app-confirm-attendance-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatDialogModule, MatButtonModule, MatCheckboxModule, Avatar],
  template: `
    <h2 mat-dialog-title>Who came to {{ data.title }}?</h2>
    <mat-dialog-content>
      <p class="muted">
        Everyone ticked gets 10 points. This is final: check-ins close once you confirm.
      </p>
      <ul class="list">
        @for (m of data.members; track m.user_id) {
          <li>
            <mat-checkbox [checked]="picked().has(m.user_id)" (change)="toggle(m.user_id)">
              <span class="who">
                <app-avatar
                  [path]="m.profile.avatar_path"
                  [url]="m.profile.avatar_url"
                  [name]="name(m.profile)"
                  [size]="28"
                />
                {{ name(m.profile) }}
              </span>
            </mat-checkbox>
          </li>
        }
      </ul>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" mat-dialog-close>Cancel</button>
      <button mat-flat-button type="button" (click)="save()">Confirm ({{ count() }})</button>
    </mat-dialog-actions>
  `,
  styles: `
    .muted {
      margin: 0 0 8px;
      color: var(--mat-sys-on-surface-variant);
      font: var(--mat-sys-body-small);
    }
    .list {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .who {
      display: inline-flex;
      align-items: center;
      gap: 8px;
    }
  `,
})
export class ConfirmAttendanceDialog {
  protected readonly data = inject<ConfirmAttendanceData>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<ConfirmAttendanceDialog, string[] | null>);
  protected readonly name = displayName;
  protected readonly picked = signal(new Set(this.data.preselected));
  protected readonly count = computed(() => this.picked().size);

  protected toggle(id: string): void {
    const next = new Set(this.picked());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    this.picked.set(next);
  }

  protected save(): void {
    this.ref.close([...this.picked()]);
  }
}

export function openConfirmAttendance(
  dialog: MatDialog,
  data: ConfirmAttendanceData,
): Promise<string[] | null | undefined> {
  return firstValueFrom(
    dialog
      .open<ConfirmAttendanceDialog, ConfirmAttendanceData, string[] | null>(
        ConfirmAttendanceDialog,
        { data, width: '420px', maxWidth: '95vw', autoFocus: false },
      )
      .afterClosed(),
  );
}
