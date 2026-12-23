import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { NotifyService } from '../../core/notify.service';
import { shrinkPhoto } from '../chat/shrink-image';
import { FundData, parseMoney } from './fund.data';

export interface FundEntryData {
  clubId: string;
  kind: 'contribution' | 'expense';
  members: { id: string; name: string }[];
  months: { value: string; label: string }[];
  monthlyCents: number | null;
}

/** Admin: record an expense (with a receipt), or a payment made another way (cash). */
@Component({
  selector: 'app-fund-entry-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ReactiveFormsModule,
    MatDialogModule,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatSelectModule,
  ],
  template: `
    <h2 mat-dialog-title>{{ expense ? 'Add an expense' : 'Add a payment' }}</h2>
    <form [formGroup]="form" (ngSubmit)="save()">
      <mat-dialog-content>
        @if (!expense) {
          <p class="muted">For money paid another way, like cash. It counts as confirmed.</p>
          <mat-form-field appearance="outline">
            <mat-label>Who paid</mat-label>
            <mat-select formControlName="userId">
              @for (m of data.members; track m.id) {
                <mat-option [value]="m.id">{{ m.name }}</mat-option>
              }
            </mat-select>
          </mat-form-field>
          <mat-form-field appearance="outline">
            <mat-label>For</mat-label>
            <mat-select formControlName="period">
              @for (m of data.months; track m.value) {
                <mat-option [value]="m.value">{{ m.label }}</mat-option>
              }
            </mat-select>
          </mat-form-field>
        }
        <mat-form-field appearance="outline">
          <mat-label>Amount</mat-label>
          <span matTextPrefix>€&nbsp;</span>
          <input matInput formControlName="amount" inputmode="decimal" autocomplete="off" />
        </mat-form-field>
        <mat-form-field appearance="outline">
          <mat-label>{{ expense ? 'What for' : 'Note (optional)' }}</mat-label>
          <input matInput formControlName="note" maxlength="200" />
        </mat-form-field>
        @if (expense) {
          <div class="receipt">
            <button mat-stroked-button type="button" (click)="file.click()">
              <mat-icon>receipt_long</mat-icon>
              {{ receipt() ? 'Change receipt' : 'Add receipt photo' }}
            </button>
            @if (receipt(); as r) {
              <span class="muted">{{ r.name }}</span>
            }
            <input #file type="file" accept="image/*" hidden (change)="pick(file)" />
          </div>
        }
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        <button mat-button type="button" mat-dialog-close>Cancel</button>
        <button mat-flat-button type="submit" [disabled]="busy()">Add</button>
      </mat-dialog-actions>
    </form>
  `,
  styles: `
    mat-form-field {
      display: block;
    }
    .muted {
      margin-block-start: 0;
    }
    .receipt {
      display: flex;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
    }
  `,
})
export class FundEntryDialog {
  protected readonly data = inject<FundEntryData>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<FundEntryDialog>);
  private readonly api = inject(FundData);
  private readonly notify = inject(NotifyService);
  protected readonly expense = this.data.kind === 'expense';
  protected readonly busy = signal(false);
  protected readonly receipt = signal<File | null>(null);

  protected readonly form = inject(NonNullableFormBuilder).group({
    userId: [''],
    // The middle option is this month.
    period: [this.data.months[Math.floor(this.data.months.length / 2)]?.value ?? ''],
    amount: [
      !this.expense && this.data.monthlyCents ? (this.data.monthlyCents / 100).toString() : '',
    ],
    note: [''],
  });

  protected pick(input: HTMLInputElement): void {
    this.receipt.set(input.files?.[0] ?? null);
    input.value = '';
  }

  protected async save(): Promise<void> {
    const v = this.form.getRawValue();
    const cents = parseMoney(v.amount);
    if (cents === null) {
      this.notify.error(null, 'Enter an amount, like 10 or 12.50.');
      return;
    }
    if (!this.expense && !v.userId) {
      this.notify.error(null, 'Pick who paid.');
      return;
    }
    if (this.expense && !v.note.trim()) {
      this.notify.error(null, 'Say what the money was spent on.');
      return;
    }
    this.busy.set(true);
    let path: string | null = null;
    try {
      const file = this.receipt();
      if (file) {
        const photo = await shrinkPhoto(file, 1600);
        path = await this.api.uploadReceipt(this.data.clubId, photo.blob, photo.ext);
      }
      await this.api.add(this.data.clubId, {
        kind: this.data.kind,
        userId: this.expense ? null : v.userId,
        cents,
        period: this.expense ? null : v.period || null,
        note: v.note,
        receiptPath: path,
      });
      this.notify.success(this.expense ? 'Expense added' : 'Payment added');
      this.ref.close(true);
    } catch (e) {
      if (path) await this.api.removeReceipt(path);
      this.notify.error(e, 'Could not add it.');
    } finally {
      this.busy.set(false);
    }
  }
}
