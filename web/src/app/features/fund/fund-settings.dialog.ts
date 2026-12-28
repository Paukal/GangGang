import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from '@angular/core';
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
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        <button mat-button type="button" mat-dialog-close [disabled]="busy()">Cancel</button>
        <button mat-flat-button type="submit" [disabled]="busy()">Save</button>
      </mat-dialog-actions>
    </form>
  `,
  styles: `
    mat-form-field {
      display: block;
      margin-block-end: 8px;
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
  private readonly session = this.api.session(inject(DestroyRef));
  private closing = false;

  constructor() {
    this.ref.beforeClosed().subscribe(() => (this.closing = true));
  }

  private current(): boolean {
    return !this.closing && this.session.current();
  }
  protected readonly busy = signal(false);

  protected readonly form = inject(NonNullableFormBuilder).group({
    iban: [this.data.current?.iban ? formatIban(this.data.current.iban) : '', Validators.required],
    recipient: [this.data.current?.recipient ?? '', Validators.required],
    monthly: [
      this.data.current?.monthly_cents ? (this.data.current.monthly_cents / 100).toString() : '',
    ],
  });

  protected async save(): Promise<void> {
    if (!this.current() || this.busy()) return;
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
    this.ref.disableClose = true;
    try {
      await this.api.saveSettings(
        this.data.clubId,
        v.iban,
        v.recipient,
        monthly,
        this.data.current?.updated_at ?? null,
        this.session,
      );
      if (!this.current()) return;
      this.notify.success('Fund settings saved');
      this.ref.close(true);
    } catch (e) {
      if (!this.current()) return;
      if ((e as { code?: string } | null)?.code === 'P7502') {
        this.notify.error(
          null,
          'Someone changed the fund settings. Reopen them to see the latest details.',
        );
        this.ref.close(true);
      } else {
        this.notify.error(e, 'Could not save the settings.');
      }
    } finally {
      this.ref.disableClose = false;
      this.busy.set(false);
    }
  }
}
