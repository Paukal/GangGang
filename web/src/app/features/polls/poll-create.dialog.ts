import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import {
  FormArray,
  FormControl,
  NonNullableFormBuilder,
  ReactiveFormsModule,
  Validators,
} from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import {
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogModule,
  MatDialogRef,
} from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { firstValueFrom } from 'rxjs';
import { NotifyService } from '../../core/notify.service';
import { addDays, clubInstant, localDate } from '../../shared/time/club-time';
import { PollsData } from './polls.data';

export interface PollCreateData {
  clubId: string;
  channelId?: string;
  eventId?: string;
  /** Shown under the title, e.g. "in #General" or "for Hike in Trakai". */
  where: string;
}

const MAX_OPTIONS = 10;

/** New poll: question, 2–10 options, optional deadline (club time). */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatCheckboxModule,
    MatDialogModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
  ],
  template: `
    <h2 mat-dialog-title>New poll</h2>
    <form [formGroup]="form" (ngSubmit)="save()">
      <mat-dialog-content class="content">
        <p class="muted where">{{ data.where }} · people can pick several options</p>
        <mat-form-field>
          <mat-label>Question</mat-label>
          <input matInput formControlName="question" maxlength="200" required cdkFocusInitial />
        </mat-form-field>

        @for (c of options.controls; track c; let i = $index) {
          <div class="option">
            <mat-form-field subscriptSizing="dynamic">
              <mat-label>Option {{ i + 1 }}</mat-label>
              <input matInput [formControl]="c" maxlength="100" />
            </mat-form-field>
            @if (options.length > 2) {
              <button
                mat-icon-button
                type="button"
                (click)="options.removeAt(i)"
                [attr.aria-label]="'Remove option ' + (i + 1)"
              >
                <mat-icon>close</mat-icon>
              </button>
            }
          </div>
        }
        @if (options.length < max) {
          <button mat-button type="button" class="more" (click)="addOption()">
            <mat-icon>add</mat-icon>
            Add option
          </button>
        }

        <mat-checkbox formControlName="hasDeadline">Close automatically</mat-checkbox>
        @if (form.controls.hasDeadline.value) {
          <div class="row">
            <mat-form-field>
              <mat-label>Date</mat-label>
              <input matInput type="date" formControlName="date" [min]="today" />
            </mat-form-field>
            <mat-form-field>
              <mat-label>Time</mat-label>
              <input matInput type="time" formControlName="time" />
            </mat-form-field>
          </div>
        }
        @if (error()) {
          <p class="form-error" role="alert">{{ error() }}</p>
        }
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        <button mat-button type="button" mat-dialog-close>Cancel</button>
        <button mat-flat-button type="submit" [disabled]="saving()">
          {{ saving() ? 'Creating…' : 'Create poll' }}
        </button>
      </mat-dialog-actions>
    </form>
  `,
  styles: `
    .content {
      display: grid;
      gap: 4px;
    }
    .where {
      margin: 0 0 12px;
      font: var(--mat-sys-body-small);
    }
    .option {
      display: flex;
      align-items: center;
      gap: 4px;
      margin-block-end: 8px;
    }
    .option mat-form-field {
      flex: 1;
      min-inline-size: 0;
    }
    .more {
      justify-self: start;
      margin-block-end: 8px;
    }
    .row {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
      gap: 0 12px;
      margin-block-start: 8px;
    }
    .form-error {
      color: var(--mat-sys-error);
      margin: 0;
    }
  `,
})
export class PollCreateDialog {
  protected readonly data = inject<PollCreateData>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<PollCreateDialog, string>);
  private readonly polls = inject(PollsData);
  private readonly notify = inject(NotifyService);
  private readonly fb = inject(NonNullableFormBuilder);
  // One idempotency key per dialog: a double tap creates one poll.
  private readonly requestId = crypto.randomUUID();

  protected readonly max = MAX_OPTIONS;
  protected readonly today = localDate();
  protected readonly saving = signal(false);
  protected readonly error = signal('');

  protected readonly options = new FormArray<FormControl<string>>([
    this.fb.control(''),
    this.fb.control(''),
  ]);
  protected readonly form = this.fb.group({
    question: ['', [Validators.required, Validators.maxLength(200)]],
    options: this.options,
    hasDeadline: [false],
    date: [addDays(localDate(), 2)],
    time: ['20:00'],
  });

  protected addOption(): void {
    if (this.options.length < MAX_OPTIONS) this.options.push(this.fb.control(''));
  }

  async save(): Promise<void> {
    this.error.set('');
    const v = this.form.getRawValue();
    const question = v.question.trim();
    const labels = v.options.map((o) => o.trim()).filter(Boolean);
    const unique = new Set(labels.map((l) => l.toLowerCase()));
    if (!question) return this.error.set('Write a question.');
    if (unique.size < 2) return this.error.set('Add at least two different options.');
    let closesAt: string | null = null;
    if (v.hasDeadline) {
      if (!v.date || !v.time) return this.error.set('Pick a date and time, or untick the box.');
      closesAt = clubInstant(v.date, v.time);
      if (Date.parse(closesAt) < Date.now() + 5 * 60_000)
        return this.error.set('The deadline must be at least 5 minutes from now.');
    }

    this.saving.set(true);
    try {
      const poll = await this.polls.create(this.requestId, {
        clubId: this.data.clubId,
        channelId: this.data.channelId,
        eventId: this.data.eventId,
        question,
        options: labels,
        closesAt,
      });
      this.notify.success('Poll created');
      this.ref.close(poll.id);
    } catch (e) {
      this.notify.error(e, 'Could not create the poll.');
    } finally {
      this.saving.set(false);
    }
  }
}

/** Opens the dialog; resolves with the new poll's id, or undefined when cancelled. */
export function openPollCreate(
  dialog: MatDialog,
  data: PollCreateData,
): Promise<string | undefined> {
  return firstValueFrom(
    dialog
      .open<PollCreateDialog, PollCreateData, string>(PollCreateDialog, {
        data,
        width: '440px',
        maxWidth: '95vw',
        autoFocus: 'first-tabbable',
      })
      .afterClosed(),
  );
}
