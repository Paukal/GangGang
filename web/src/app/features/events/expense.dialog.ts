import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatCheckboxModule } from '@angular/material/checkbox';
import {
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogModule,
  MatDialogRef,
} from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { NotifyService } from '../../core/notify.service';
import { confirmAction } from '../../shared/ui/confirm-dialog';
import { money, parseMoney } from '../fund/fund.data';
import { ExpensesData } from './expenses.data';
import { type Expense, splitEqually } from './expenses.model';

export interface ExpensePerson {
  id: string;
  name: string;
}

export interface ExpenseDialogData {
  eventId: string;
  people: ExpensePerson[];
  /** Ticked when adding (who was there / going). */
  defaultIds: string[];
  me: string;
  expense?: Expense;
  canDelete?: boolean;
}

/** Add or change an expense: what, how much, who paid, and who shares it. */
@Component({
  selector: 'app-expense-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    MatDialogModule,
    MatButtonModule,
    MatButtonToggleModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatInputModule,
  ],
  template: `
    <h2 mat-dialog-title>{{ data.expense ? 'Change expense' : 'Add expense' }}</h2>
    <mat-dialog-content>
      <div class="row">
        <mat-form-field appearance="outline" class="what">
          <mat-label>What for</mat-label>
          <input
            matInput
            maxlength="80"
            placeholder="Pizza, taxi, tickets…"
            [ngModel]="title()"
            (ngModelChange)="title.set($event)"
          />
        </mat-form-field>
        <mat-form-field appearance="outline" class="amount">
          <mat-label>Amount €</mat-label>
          <input
            matInput
            inputmode="decimal"
            placeholder="0.00"
            [ngModel]="amountText()"
            (ngModelChange)="amountText.set($event)"
          />
        </mat-form-field>
      </div>

      <label class="payer">
        <span>Paid by</span>
        <select [ngModel]="paidBy()" (ngModelChange)="paidBy.set($event)" aria-label="Paid by">
          @for (p of data.people; track p.id) {
            <option [value]="p.id">{{ p.id === data.me ? 'Me' : p.name }}</option>
          }
        </select>
      </label>

      <div class="split-head">
        <span>Split</span>
        <mat-button-toggle-group
          hideSingleSelectionIndicator
          [value]="mode()"
          (change)="mode.set($event.value)"
          aria-label="How to split"
        >
          <mat-button-toggle value="equal">Equally</mat-button-toggle>
          <mat-button-toggle value="exact">Exact amounts</mat-button-toggle>
        </mat-button-toggle-group>
      </div>

      <ul class="people" role="list">
        @for (p of data.people; track p.id) {
          <li>
            <mat-checkbox [checked]="picked().has(p.id)" (change)="toggle(p.id, $event.checked)">
              {{ p.id === data.me ? 'Me' : p.name }}
            </mat-checkbox>
            @if (picked().has(p.id)) {
              @if (mode() === 'equal') {
                <span class="muted">{{ equalShare(p.id) }}</span>
              } @else {
                <input
                  class="exact"
                  inputmode="decimal"
                  placeholder="0.00"
                  [attr.aria-label]="'Share for ' + p.name"
                  [ngModel]="exact().get(p.id) ?? ''"
                  (ngModelChange)="setExact(p.id, $event)"
                />
              }
            }
          </li>
        }
      </ul>
      @if (hint(); as h) {
        <p class="hint" [class.bad]="!valid()">{{ h }}</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions>
      @if (data.expense && data.canDelete) {
        <button mat-button type="button" class="delete" [disabled]="busy()" (click)="remove()">
          Delete
        </button>
      }
      <span class="spacer"></span>
      <button mat-button type="button" mat-dialog-close>Cancel</button>
      <button mat-flat-button type="button" [disabled]="!valid() || busy()" (click)="save()">
        Save
      </button>
    </mat-dialog-actions>
  `,
  styles: `
    .row {
      display: grid;
      grid-template-columns: minmax(0, 1fr) 7.5em;
      gap: 8px;
    }
    .payer,
    .split-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 12px;
      font: var(--mat-sys-title-small);
    }
    select,
    .exact {
      padding: 6px 10px;
      border: 1px solid var(--mat-sys-outline);
      border-radius: 8px;
      background: var(--mat-sys-surface);
      color: var(--mat-sys-on-surface);
      font: var(--mat-sys-body-large);
    }
    select {
      max-inline-size: 60%;
    }
    .exact {
      inline-size: 6em;
      text-align: end;
    }
    .people {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .people li {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      min-block-size: 44px;
    }
    .muted {
      color: var(--mat-sys-on-surface-variant);
    }
    .hint {
      margin: 8px 0 0;
      color: var(--mat-sys-on-surface-variant);
      font: var(--mat-sys-body-medium);
    }
    .hint.bad {
      color: var(--mat-sys-error);
    }
    .spacer {
      flex: 1;
    }
    .delete {
      color: var(--mat-sys-error);
    }
  `,
})
export class ExpenseDialog {
  protected readonly data = inject<ExpenseDialogData>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<ExpenseDialog, 'saved' | 'deleted'>);
  private readonly expenses = inject(ExpensesData);
  private readonly notify = inject(NotifyService);
  private readonly dialog = inject(MatDialog);

  private readonly start = this.data.expense;
  protected readonly title = signal(this.start?.title ?? '');
  protected readonly amountText = signal(
    this.start ? (this.start.amount_cents / 100).toFixed(2) : '',
  );
  protected readonly paidBy = signal(this.start?.paid_by ?? this.data.me);
  protected readonly picked = signal<ReadonlySet<string>>(
    new Set(this.start ? this.start.shares.map((s) => s.user_id) : this.defaults()),
  );
  /** Equal unless the saved shares weren't an equal split. */
  protected readonly mode = signal<'equal' | 'exact'>(this.startMode());
  /** Exact amounts as typed, per person. */
  protected readonly exact = signal<ReadonlyMap<string, string>>(
    new Map(this.start?.shares.map((s) => [s.user_id, (s.amount_cents / 100).toFixed(2)]) ?? []),
  );
  protected readonly busy = signal(false);

  protected readonly amount = computed(() => parseMoney(this.amountText() ?? ''));
  /** In list order, so leftover cents land on the same people every time. */
  private readonly ids = computed(() =>
    this.data.people.map((p) => p.id).filter((id) => this.picked().has(id)),
  );
  private readonly equal = computed(() => splitEqually(this.amount() ?? 0, this.ids()));
  /** Exact mode: typed amounts in cents (null if any is invalid). */
  private readonly exactCents = computed(() => {
    const out = new Map<string, number>();
    for (const id of this.ids()) {
      const text = (this.exact().get(id) ?? '').trim();
      const cents = text === '' || /^0+([.,]0*)?$/.test(text) ? 0 : parseMoney(text);
      if (cents === null) return null;
      out.set(id, cents);
    }
    return out;
  });
  private readonly shares = computed(() =>
    this.mode() === 'equal' ? this.equal() : this.exactCents(),
  );
  private readonly assigned = computed(() =>
    [...(this.shares()?.values() ?? [])].reduce((a, b) => a + b, 0),
  );
  protected readonly valid = computed(
    () =>
      !!this.title().trim() &&
      !!this.amount() &&
      this.ids().length > 0 &&
      !!this.shares() &&
      this.assigned() === this.amount(),
  );
  protected readonly hint = computed(() => {
    const amount = this.amount();
    if (!amount || !this.ids().length) return null;
    if (this.mode() === 'equal') {
      const n = this.ids().length;
      return n === 1 ? 'One person pays it all' : `Split ${n} ways`;
    }
    if (!this.exactCents()) return 'Check the amounts';
    const left = amount - this.assigned();
    if (left === 0) return 'Adds up ✓';
    return left > 0 ? `${money(left)} left to assign` : `${money(-left)} too much`;
  });

  protected equalShare(id: string): string {
    return money(this.equal().get(id) ?? 0);
  }

  protected toggle(id: string, on: boolean): void {
    this.picked.update((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  protected setExact(id: string, text: string): void {
    this.exact.update((prev) => new Map(prev).set(id, text ?? ''));
  }

  protected async save(): Promise<void> {
    const shares = this.shares();
    const amount = this.amount();
    if (!this.valid() || !shares || !amount || this.busy()) return;
    this.busy.set(true);
    try {
      await this.expenses.save(
        this.data.eventId,
        this.start?.id ?? null,
        this.title().trim(),
        amount,
        this.paidBy(),
        shares,
      );
      this.ref.close('saved');
    } catch (e) {
      this.notify.error(e, 'Could not save the expense.');
    } finally {
      this.busy.set(false);
    }
  }

  protected async remove(): Promise<void> {
    const e = this.start;
    if (!e) return;
    const ok = await confirmAction(this.dialog, {
      title: `Delete "${e.title}"?`,
      message: 'Balances will be worked out without it.',
      confirmLabel: 'Delete',
    });
    if (!ok) return;
    this.busy.set(true);
    try {
      await this.expenses.remove(e.id);
      this.ref.close('deleted');
    } catch (err) {
      this.notify.error(err, 'Could not delete the expense.');
    } finally {
      this.busy.set(false);
    }
  }

  private defaults(): string[] {
    const known = new Set(this.data.people.map((p) => p.id));
    const ids = new Set(this.data.defaultIds.filter((id) => known.has(id)));
    ids.add(this.data.me);
    return [...ids];
  }

  private startMode(): 'equal' | 'exact' {
    const e = this.start;
    if (!e) return 'equal';
    const order = this.data.people
      .map((p) => p.id)
      .filter((id) => e.shares.some((s) => s.user_id === id));
    const equal = splitEqually(e.amount_cents, order);
    return e.shares.every((s) => equal.get(s.user_id) === s.amount_cents) ? 'equal' : 'exact';
  }
}
