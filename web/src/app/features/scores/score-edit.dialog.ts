import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import {
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogModule,
  MatDialogRef,
} from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { firstValueFrom } from 'rxjs';
import type { Score } from './scores.data';

export interface ScoreEditData {
  name: string;
  score: Score;
}

export interface ScoreEditResult {
  attended: number;
  organized: number;
  failed: number;
  reason: string;
}

/** Admins change someone's numbers (attended, organized, failed) with a reason. */
@Component({
  selector: 'app-score-edit-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ReactiveFormsModule,
    MatDialogModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
  ],
  template: `
    <h2 mat-dialog-title>{{ data.name }}'s score</h2>
    <form [formGroup]="form" (ngSubmit)="save()">
      <mat-dialog-content class="fields">
        <mat-form-field>
          <mat-label>Events attended</mat-label>
          <input matInput type="number" min="0" max="1000" formControlName="attended" />
        </mat-form-field>
        <mat-form-field>
          <mat-label>Meets organized</mat-label>
          <input matInput type="number" min="0" max="1000" formControlName="organized" />
        </mat-form-field>
        <mat-form-field>
          <mat-label>Failed organizing</mat-label>
          <input matInput type="number" min="0" max="1000" formControlName="failed" />
        </mat-form-field>
        <mat-form-field>
          <mat-label>Reason (optional)</mat-label>
          <input matInput maxlength="200" formControlName="reason" />
        </mat-form-field>
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        <button mat-button type="button" mat-dialog-close>Cancel</button>
        <button mat-flat-button type="submit" [disabled]="form.invalid">Save</button>
      </mat-dialog-actions>
    </form>
  `,
  styles: `
    .fields {
      display: grid;
      gap: 4px;
      padding-block-start: 8px;
    }
  `,
})
export class ScoreEditDialog {
  protected readonly data = inject<ScoreEditData>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<ScoreEditDialog, ScoreEditResult>);
  private readonly count = [Validators.required, Validators.min(0), Validators.max(1000)];
  protected readonly form = inject(NonNullableFormBuilder).group({
    attended: [this.data.score.attended, this.count],
    organized: [this.data.score.organized, this.count],
    failed: [this.data.score.failed, this.count],
    reason: [''],
  });

  protected save(): void {
    if (this.form.invalid) return;
    const v = this.form.getRawValue();
    this.ref.close({
      attended: Math.round(v.attended),
      organized: Math.round(v.organized),
      failed: Math.round(v.failed),
      reason: v.reason.trim(),
    });
  }
}

export function openScoreEdit(
  dialog: MatDialog,
  data: ScoreEditData,
): Promise<ScoreEditResult | undefined> {
  return firstValueFrom(
    dialog
      .open<ScoreEditDialog, ScoreEditData, ScoreEditResult>(ScoreEditDialog, {
        data,
        width: '360px',
        maxWidth: '95vw',
      })
      .afterClosed(),
  );
}
