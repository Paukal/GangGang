import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { NotifyService } from '../../core/notify.service';
import { FundData, money, parseMoney, parseSignedMoney, type FundMemberRow } from './fund.data';

export interface FundMemberData {
  clubId: string;
  name: string;
  row: FundMemberRow;
}

const euros = (cents: number) => (cents / 100).toString();

/** Admin: one member's starter's fee and a correction to what they've paid in. */
@Component({
  selector: 'app-fund-member-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ReactiveFormsModule,
    MatDialogModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
  ],
  template: `
    <h2 mat-dialog-title>{{ data.name }}</h2>
    <form [formGroup]="form" (ngSubmit)="save()">
      <mat-dialog-content>
        <mat-form-field appearance="outline">
          <mat-label>Starter's fee</mat-label>
          <span matTextPrefix>€&nbsp;</span>
          <input matInput formControlName="fee" inputmode="decimal" autocomplete="off" />
          <mat-hint>Leave empty if they haven't paid it yet</mat-hint>
        </mat-form-field>
        <p class="paid">
          Confirmed payments into the fund:
          <strong>{{ money(data.row.paid_cents) }}</strong>
        </p>
        <mat-form-field appearance="outline">
          <mat-label>Correction</mat-label>
          <span matTextPrefix>€&nbsp;</span>
          <input matInput formControlName="adjustment" inputmode="decimal" autocomplete="off" />
          <mat-hint>Added to their amount, e.g. 20 paid before the app, or −5 to take off</mat-hint>
        </mat-form-field>
        <p class="note">
          These are records for you: they don't change the fund total. To add money to the fund, add
          a payment.
        </p>
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        <button mat-button type="button" mat-dialog-close>Cancel</button>
        <button mat-flat-button type="submit" [disabled]="busy()">Save</button>
      </mat-dialog-actions>
    </form>
  `,
  styles: `
    mat-form-field {
      display: block;
      margin-block-end: 8px;
    }
    .paid {
      margin: 8px 0 16px;
      font: var(--mat-sys-body-medium);
    }
    .note {
      margin: 16px 0 0;
      font: var(--mat-sys-body-small);
      color: var(--mat-sys-on-surface-variant);
    }
  `,
})
export class FundMemberDialog {
  protected readonly data = inject<FundMemberData>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<FundMemberDialog>);
  private readonly api = inject(FundData);
  private readonly notify = inject(NotifyService);
  protected readonly money = money;
  protected readonly busy = signal(false);

  protected readonly form = inject(NonNullableFormBuilder).group({
    fee: [this.data.row.starter_fee_cents != null ? euros(this.data.row.starter_fee_cents) : ''],
    adjustment: [this.data.row.adjustment_cents ? euros(this.data.row.adjustment_cents) : ''],
  });

  protected async save(): Promise<void> {
    const v = this.form.getRawValue();
    const fee = v.fee.trim() ? parseMoney(v.fee) : null;
    if (v.fee.trim() && fee === null) {
      this.notify.error(null, 'The starter’s fee should look like 50 or 49.99.');
      return;
    }
    const adjustment = parseSignedMoney(v.adjustment);
    if (adjustment === null) {
      this.notify.error(null, 'The correction should look like 20 or −5.');
      return;
    }
    this.busy.set(true);
    try {
      await this.api.setMember(this.data.clubId, this.data.row.user_id, fee, adjustment);
      this.ref.close(true);
    } catch (e) {
      this.notify.error(e, 'Could not save.');
    } finally {
      this.busy.set(false);
    }
  }
}
