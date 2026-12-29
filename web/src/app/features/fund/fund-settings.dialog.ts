import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { NotifyService } from '../../core/notify.service';
import { FundData, formatIban, parseMoney, type FundSettings } from './fund.data';

export interface FundSettingsData {
  clubId: string;
  current: FundSettings | null;
}

/** Admin: where members pay (account and name) and the usual monthly amount. */
@Component({
  selector: 'app-fund-settings-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ReactiveFormsModule,
    MatDialogModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
  ],
  template: `
    <h2 mat-dialog-title>Fund settings</h2>
    <form [formGroup]="form" (ngSubmit)="save()">
      <mat-dialog-content>
        <p class="muted">Members pay by bank transfer to this account.</p>
        <mat-form-field appearance="outline">
          <mat-label>Account number (IBAN)</mat-label>
          <input matInput formControlName="iban" autocomplete="off" spellcheck="false" />
        </mat-form-field>
        <mat-form-field appearance="outline">
          <mat-label>Account holder</mat-label>
          <input matInput formControlName="recipient" maxlength="70" />
          <mat-hint>As your bank shows it</mat-hint>
        </mat-form-field>
        <mat-form-field appearance="outline">
          <mat-label>Monthly amount (optional)</mat-label>
          <span matTextPrefix>€&nbsp;</span>
          <input matInput formControlName="monthly" inputmode="decimal" autocomplete="off" />
          <mat-hint>Shown as the amount to pay each month</mat-hint>
        </mat-form-field>
        <mat-form-field appearance="outline">
          <mat-label>Payment link (optional)</mat-label>
          <input
            matInput
            formControlName="payLink"
            type="url"
            inputmode="url"
            autocomplete="off"
            spellcheck="false"
            maxlength="500"
          />
          <mat-hint>
            Make a money request in your Swedbank app, copy its link and paste it here. The fund
            page gets a "Pay with Swedbank" button that opens it.
          </mat-hint>
        </mat-form-field>
        <mat-form-field appearance="outline">
          <mat-label>Fund rules (optional)</mat-label>
          <textarea matInput formControlName="rules" rows="8" maxlength="10000"></textarea>
          <mat-hint>One rule per line. Shown to everyone on the fund page.</mat-hint>
        </mat-form-field>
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
    mat-form-field:last-of-type {
      margin-block-end: 24px;
    }
    .muted {
      margin-block-start: 0;
    }
  `,
})
export class FundSettingsDialog {
  private readonly data = inject<FundSettingsData>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<FundSettingsDialog>);
  private readonly api = inject(FundData);
  private readonly notify = inject(NotifyService);
  protected readonly busy = signal(false);

  protected readonly form = inject(NonNullableFormBuilder).group({
    iban: [this.data.current?.iban ? formatIban(this.data.current.iban) : '', Validators.required],
    recipient: [this.data.current?.recipient ?? '', Validators.required],
    monthly: [
      this.data.current?.monthly_cents ? (this.data.current.monthly_cents / 100).toString() : '',
    ],
    payLink: [this.data.current?.pay_link ?? ''],
    rules: [this.data.current?.rules ?? ''],
  });

  protected async save(): Promise<void> {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    const monthly = v.monthly.trim() ? parseMoney(v.monthly) : null;
    if (v.monthly.trim() && monthly === null) {
      this.notify.error(null, 'The monthly amount should look like 10 or 12.50.');
      return;
    }
    this.busy.set(true);
    try {
      await this.api.saveSettings(this.data.clubId, v.iban, v.recipient, monthly);
      const rules = v.rules.trim() || null;
      if (rules !== (this.data.current?.rules ?? null)) {
        await this.api.saveRules(this.data.clubId, rules);
      }
      const link = v.payLink.trim() || null;
      if (link !== (this.data.current?.pay_link ?? null)) {
        await this.api.savePayLink(this.data.clubId, link);
      }
      this.notify.success('Fund settings saved');
      this.ref.close(true);
    } catch (e) {
      this.notify.error(e, 'Could not save the settings.');
    } finally {
      this.busy.set(false);
    }
  }
}
