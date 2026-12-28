import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { AuthService } from '../../core/auth.service';
import { ClubService, shortName } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { confirmAction } from '../../shared/ui/confirm-dialog';
import { money } from '../fund/fund.data';
import type { MemberRow } from '../members/members.data';
import { ExpenseDialog, type ExpenseDialogData, type ExpensePerson } from './expense.dialog';
import { ExpensesData } from './expenses.data';
import { balances, type Expense, type Settlement, settleUp, type Transfer } from './expenses.model';

/** Split the bill: what was paid for an event, who owes whom, and paying back. */
@Component({
  selector: 'app-event-expenses',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatCardModule, MatButtonModule, MatIconModule],
  template: `
    <mat-card appearance="outlined">
      <mat-card-header>
        <mat-card-title>Split the bill</mat-card-title>
        <mat-card-subtitle>
          @if (expenses().length) {
            {{ money(total()) }} spent · {{ expenses().length }}
            {{ expenses().length === 1 ? 'expense' : 'expenses' }}
          } @else {
            Add what you paid and see who owes whom
          }
        </mat-card-subtitle>
      </mat-card-header>
      <mat-card-content>
        @if (expenses().length) {
          <p class="mine" [class.owed]="myBalance() > 0" [class.owe]="myBalance() < 0">
            @if (myBalance() > 0) {
              You're owed {{ money(myBalance()) }}
            } @else if (myBalance() < 0) {
              You owe {{ money(-myBalance()) }}
            } @else {
              You're all square
            }
          </p>

          @if (transfers().length) {
            <h3>Settle up</h3>
            <ul role="list" class="transfers">
              @for (t of transfers(); track t.from + t.to) {
                <li>
                  <span class="who">
                    <strong>{{ nameOf(t.from) }}</strong>
                    <mat-icon aria-hidden="true">arrow_forward</mat-icon>
                    <strong>{{ nameOf(t.to) }}</strong>
                  </span>
                  <span class="amt">{{ money(t.cents) }}</span>
                  @if (t.from === myId() || t.to === myId() || club.isAdmin()) {
                    <button
                      mat-stroked-button
                      type="button"
                      [disabled]="busy()"
                      (click)="settle(t)"
                    >
                      Paid
                    </button>
                  } @else {
                    <span aria-hidden="true"></span>
                  }
                </li>
              }
            </ul>
          } @else {
            <p class="muted">Everyone is settled up 🎉</p>
          }

          <h3>Expenses</h3>
          <ul role="list" class="expenses">
            @for (e of expenses(); track e.id) {
              <li>
                <button
                  type="button"
                  class="expense"
                  [disabled]="!canEdit(e)"
                  [attr.aria-label]="canEdit(e) ? 'Change ' + e.title : null"
                  (click)="edit(e)"
                >
                  <span class="line">
                    <span class="title">{{ e.title }}</span>
                    <span class="amt">{{ money(e.amount_cents) }}</span>
                  </span>
                  <span class="sub">
                    {{ e.paid_by === myId() ? 'You' : nameOf(e.paid_by) }} paid ·
                    {{
                      e.shares.length === 1 ? 'for 1 person' : 'split ' + e.shares.length + ' ways'
                    }}
                    @if (myShare(e); as s) {
                      · your share {{ money(s) }}
                    }
                  </span>
                </button>
              </li>
            }
          </ul>

          @if (settlements().length) {
            <h3>Paid back</h3>
            <ul role="list" class="paid">
              @for (s of settlements(); track s.id) {
                <li>
                  <span>
                    {{ s.from_user === myId() ? 'You' : nameOf(s.from_user) }} paid
                    {{ s.to_user === myId() ? 'you' : nameOf(s.to_user) }}
                    {{ money(s.amount_cents) }}
                  </span>
                  @if (s.created_by === myId() || club.isAdmin()) {
                    <button
                      mat-icon-button
                      type="button"
                      aria-label="Undo this payment"
                      [disabled]="busy()"
                      (click)="unsettle(s)"
                    >
                      <mat-icon>undo</mat-icon>
                    </button>
                  }
                </li>
              }
            </ul>
          }
        }
      </mat-card-content>
      <mat-card-actions>
        <button mat-stroked-button type="button" (click)="add()">
          <mat-icon>receipt_long</mat-icon>
          Add expense
        </button>
      </mat-card-actions>
    </mat-card>
  `,
  styles: `
    h3 {
      margin: 16px 0 4px;
      font: var(--mat-sys-title-small);
    }
    ul {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .mine {
      margin: 0;
      font: var(--mat-sys-title-medium);
    }
    .mine.owed {
      color: var(--mat-sys-primary);
    }
    .mine.owe {
      color: var(--mat-sys-error);
    }
    .muted {
      margin: 8px 0 0;
      color: var(--mat-sys-on-surface-variant);
    }
    .transfers li {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto 5.5em;
      align-items: center;
      gap: 8px;
      min-block-size: 44px;
    }
    .who {
      display: flex;
      align-items: center;
      gap: 4px;
      min-inline-size: 0;
      strong {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      mat-icon {
        flex: none;
        font-size: 18px;
        inline-size: 18px;
        block-size: 18px;
        color: var(--mat-sys-on-surface-variant);
      }
    }
    .amt {
      font: var(--mat-sys-title-small);
      white-space: nowrap;
    }
    .expense {
      display: flex;
      flex-direction: column;
      gap: 2px;
      inline-size: 100%;
      padding: 8px 0;
      border: 0;
      border-block-end: 1px solid var(--mat-sys-outline-variant);
      background: none;
      color: inherit;
      text-align: start;
      font: inherit;
      cursor: pointer;
    }
    .expense:disabled {
      cursor: default;
      color: inherit;
    }
    .expenses li:last-child .expense {
      border-block-end: 0;
    }
    .line {
      display: flex;
      justify-content: space-between;
      gap: 8px;
    }
    .title {
      min-inline-size: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font: var(--mat-sys-body-large);
    }
    .sub {
      color: var(--mat-sys-on-surface-variant);
      font: var(--mat-sys-body-small);
    }
    .paid li {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      min-block-size: 40px;
      color: var(--mat-sys-on-surface-variant);
    }
  `,
})
export class EventExpenses {
  readonly eventId = input.required<string>();
  readonly members = input.required<MemberRow[]>();
  /** Ticked by default when adding (organizer, going, checked in). */
  readonly defaultIds = input<string[]>([]);

  private readonly data = inject(ExpensesData);
  private readonly auth = inject(AuthService);
  protected readonly club = inject(ClubService);
  private readonly notify = inject(NotifyService);
  private readonly dialog = inject(MatDialog);

  protected readonly money = money;
  protected readonly myId = computed(() => this.auth.user()?.id ?? null);
  protected readonly expenses = signal<Expense[]>([]);
  protected readonly settlements = signal<Settlement[]>([]);
  protected readonly busy = signal(false);

  private readonly names = computed(
    () => new Map(this.members().map((m) => [m.user_id, shortName(m.profile)] as const)),
  );
  protected readonly total = computed(() =>
    this.expenses().reduce((sum, e) => sum + e.amount_cents, 0),
  );
  private readonly balanceMap = computed(() => balances(this.expenses(), this.settlements()));
  protected readonly myBalance = computed(() => this.balanceMap().get(this.myId() ?? '') ?? 0);
  protected readonly transfers = computed(() => settleUp(this.balanceMap()));

  constructor() {
    effect(() => {
      const id = this.eventId();
      untracked(() => void this.load(id));
    });
  }

  protected nameOf(id: string): string {
    return this.names().get(id) || 'Someone';
  }

  protected myShare(e: Expense): number {
    return e.shares.find((s) => s.user_id === this.myId())?.amount_cents ?? 0;
  }

  protected canEdit(e: Expense): boolean {
    const me = this.myId();
    return !!me && (e.created_by === me || e.paid_by === me || this.club.isAdmin());
  }

  protected add(): void {
    this.open(undefined);
  }

  protected edit(e: Expense): void {
    if (this.canEdit(e)) this.open(e);
  }

  protected async settle(t: Transfer): Promise<void> {
    const ok = await confirmAction(this.dialog, {
      title: 'Mark as paid?',
      message: `${this.nameOf(t.from)} paid ${this.nameOf(t.to)} ${money(t.cents)}.`,
      confirmLabel: 'Paid',
    });
    if (!ok) return;
    this.busy.set(true);
    try {
      await this.data.settle(this.eventId(), t.from, t.to, t.cents);
      this.notify.success('Marked as paid');
      await this.load(this.eventId());
    } catch (e) {
      this.notify.error(e, 'Could not mark it as paid.');
    } finally {
      this.busy.set(false);
    }
  }

  protected async unsettle(s: Settlement): Promise<void> {
    this.busy.set(true);
    try {
      await this.data.unsettle(s.id);
      await this.load(this.eventId());
    } catch (e) {
      this.notify.error(e, 'Could not undo the payment.');
    } finally {
      this.busy.set(false);
    }
  }

  private open(expense: Expense | undefined): void {
    const me = this.myId();
    if (!me) return;
    const people: ExpensePerson[] = this.members()
      .map((m) => ({ id: m.user_id, name: shortName(m.profile) }))
      .sort((a, b) => (a.id === me ? -1 : b.id === me ? 1 : a.name.localeCompare(b.name)));
    this.dialog
      .open<ExpenseDialog, ExpenseDialogData, 'saved' | 'deleted'>(ExpenseDialog, {
        data: {
          eventId: this.eventId(),
          people,
          defaultIds: this.defaultIds(),
          me,
          expense,
          canDelete: expense ? this.canEdit(expense) : false,
        },
        width: '480px',
        maxWidth: '94vw',
        autoFocus: expense ? false : 'first-tabbable',
      })
      .afterClosed()
      .subscribe((r) => {
        if (!r) return;
        this.notify.success(r === 'deleted' ? 'Expense deleted' : 'Expense saved');
        void this.load(this.eventId());
      });
  }

  private async load(eventId: string): Promise<void> {
    try {
      const { expenses, settlements } = await this.data.load(eventId);
      if (eventId !== this.eventId()) return;
      this.expenses.set(expenses);
      this.settlements.set(settlements);
    } catch (e) {
      console.warn('Could not load expenses', e);
    }
  }
}
