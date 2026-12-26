import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { firstValueFrom } from 'rxjs';
import { confirmAction } from '../../shared/ui/confirm-dialog';
import {
  forgetUnresolvedFundRequests,
  FundJournalError,
  reserveFundRequest,
  separateFundRequest,
  type FundRequest,
} from './fund-request';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatDialogModule, MatButtonModule],
  template: `
    <h2 mat-dialog-title>Check your earlier save</h2>
    <mat-dialog-content>
      This device has an unconfirmed save with the same details. Retry it to check or complete that
      save. Check the ledger first if you intend to record a separate entry.
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button mat-dialog-close cdkFocusInitial>Cancel</button>
      <button mat-button [mat-dialog-close]="'separate'">Record separate entry</button>
      <button mat-flat-button [mat-dialog-close]="'retry'">Retry earlier save</button>
    </mat-dialog-actions>
  `,
})
export class FundRecoveryDialog {}

export const reconciledFundMessage =
  'Earlier save reconciled. Check the ledger for its current status.';

interface FundRecovery {
  request: FundRequest;
  reconciled: boolean;
}

export async function recoverFundRequest(
  dialog: MatDialog,
  key: string[],
  receiptClub: string | null,
  previousId: string | undefined,
  active: () => boolean,
): Promise<FundRecovery | null> {
  let reservation = await reserveFundRequest(key, receiptClub, active, previousId);
  if (!reservation || !active()) return null;
  if ('changed' in reservation) {
    const separate = await confirmAction(dialog, {
      title: 'The earlier save was reconciled or changed',
      message:
        'Check the ledger before saving these details again. Continue only to record a separate entry.',
      confirmLabel: 'Record separate entry',
    });
    if (!separate || !active()) return null;
    if (reservation.id) {
      const replacement = await separateFundRequest(key, reservation.id, receiptClub, active);
      if (!replacement && active()) throw new FundJournalError();
      return replacement && { request: replacement, reconciled: false };
    }
    reservation = await reserveFundRequest(key, receiptClub, active);
    if (!reservation || !active()) return null;
  }
  if ('full' in reservation) {
    const reset = await confirmAction(dialog, {
      title: 'Review unconfirmed fund saves',
      message:
        'This device has too many unconfirmed saves. Cancel and check the ledger first. Clear the saved retry information only after checking those entries. This does not change the ledger, and future saves will be treated as new.',
      confirmLabel: 'Clear retry information',
      destructive: true,
    });
    if (!reset || !active()) return null;
    await forgetUnresolvedFundRequests(key[1], reservation.full, active);
    reservation = await reserveFundRequest(key, receiptClub, active);
    if (!reservation || !active()) return null;
    if ('full' in reservation || 'changed' in reservation) throw new FundJournalError();
  }
  if ('changed' in reservation) throw new FundJournalError();
  const { request, existing } = reservation;
  if (!existing) return { request, reconciled: false };
  const choice = await firstValueFrom(
    dialog.open(FundRecoveryDialog, { width: '420px' }).afterClosed(),
  );
  if (!active()) return null;
  if (choice === 'retry') return { request, reconciled: true };
  if (choice !== 'separate') return null;
  const separate = await separateFundRequest(key, request.id, receiptClub, active);
  if (!separate && active()) throw new FundJournalError();
  return separate && { request: separate, reconciled: false };
}
