import { FundMemberDialog, type FundMemberData } from './fund-member.dialog';
import { shortAgo } from '../../core/presence.service';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatMenuModule } from '@angular/material/menu';
import { MatSelectModule } from '@angular/material/select';
import { ClubService, displayName, shortName } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { confirmAction } from '../../shared/ui/confirm-dialog';
import { PageState } from '../../shared/ui/page-state';
import { formatClubInstant, localDate } from '../../shared/time/club-time';
import { MembersData, type MemberRow } from '../members/members.data';
import { FundEntryDialog, type FundEntryData } from './fund-entry.dialog';
import { FundSettingsDialog, type FundSettingsData } from './fund-settings.dialog';
import {
  FundData,
  formatIban,
  money,
  parseMoney,
  type FundEntry,
  type FundMemberRow,
  type FundSettings,
} from './fund.data';
import { PaymentQr, epcPayload } from './payment-qr';

/** "2026-12-01" → "December 2026" */
function monthLabel(period: string): string {
  return new Date(period + 'T00:00:00Z').toLocaleDateString('en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function addMonths(period: string, n: number): string {
  const d = new Date(period + 'T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
}

interface Line {
  e: FundEntry;
  title: string;
  sub: string;
  amount: string;
  out: boolean;
}

/**
 * The club fund: what's in it, how to pay (account, amount, reference and a payment QR code for
 * the banking app), who paid this month, and every payment and expense. Money moves by ordinary
 * bank transfer; admins confirm payments when they see them in the bank.
 */
@Component({
  selector: 'app-fund-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    MatButtonModule,
    MatCardModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatMenuModule,
    MatSelectModule,
    PageState,
    PaymentQr,
  ],
  template: `
    <header class="page-header">
      <h1>Club fund</h1>
      @if (isAdmin()) {
        <button mat-icon-button type="button" aria-label="Fund settings" (click)="openSettings()">
          <mat-icon>settings</mat-icon>
        </button>
      }
    </header>

    @if (error()) {
      <app-page-state kind="error" title="Couldn't load the fund" (retry)="load()" />
    } @else if (!loaded()) {
      <app-page-state kind="loading" />
    } @else {
      <mat-card appearance="outlined" class="balance">
        <mat-card-content>
          <span class="label">In the fund</span>
          <strong class="total" [class.negative]="totals().balance < 0">
            {{ money(totals().balance) }}
          </strong>
          <span class="muted">
            {{ money(totals().paidIn) }} paid in · {{ money(totals().spent) }} spent
          </span>
          @if (totals().pending) {
            <span class="muted">{{ money(totals().pending) }} waiting for confirmation</span>
          }
        </mat-card-content>
      </mat-card>

      @if (isAdmin() && pending().length) {
        <mat-card appearance="outlined">
          <mat-card-header>
            <mat-icon mat-card-avatar>hourglass_top</mat-icon>
            <mat-card-title>Waiting for confirmation</mat-card-title>
            <mat-card-subtitle>Confirm when you see them in the bank</mat-card-subtitle>
          </mat-card-header>
          <mat-card-content>
            <ul class="pending">
              @for (l of pending(); track l.e.id) {
                <li>
                  <span class="who">
                    <strong>{{ l.title }} · {{ l.amount }}</strong>
                    <span class="muted">{{ l.sub }}</span>
                  </span>
                  <span class="actions">
                    <button mat-stroked-button type="button" (click)="review(l.e, false)">
                      Not found
                    </button>
                    <button mat-flat-button type="button" (click)="review(l.e, true)">
                      Confirm
                    </button>
                  </span>
                </li>
              }
            </ul>
          </mat-card-content>
        </mat-card>
      }

      @if (settings()?.iban; as iban) {
        <mat-card appearance="outlined">
          <mat-card-header>
            <mat-icon mat-card-avatar>payments</mat-icon>
            <mat-card-title>Pay into the fund</mat-card-title>
            <mat-card-subtitle>{{ myStatus() }}</mat-card-subtitle>
          </mat-card-header>
          <mat-card-content>
            <div class="pay-form">
              <mat-form-field appearance="outline" subscriptSizing="dynamic">
                <mat-label>Amount</mat-label>
                <span matTextPrefix>€&nbsp;</span>
                <input
                  matInput
                  inputmode="decimal"
                  autocomplete="off"
                  [value]="amountText()"
                  (input)="amountText.set($any($event.target).value)"
                />
              </mat-form-field>
              <mat-form-field appearance="outline" subscriptSizing="dynamic">
                <mat-label>For</mat-label>
                <mat-select [value]="period()" (selectionChange)="period.set($event.value)">
                  @for (m of months(); track m.value) {
                    <mat-option [value]="m.value">{{ m.label }}</mat-option>
                  }
                </mat-select>
              </mat-form-field>
            </div>

            @if (settings()?.pay_link; as link) {
              <a
                mat-flat-button
                class="pay-link"
                [href]="link"
                target="_blank"
                rel="noopener"
                (click)="linkOpened()"
              >
                <mat-icon>account_balance</mat-icon>
                {{ payLabel() }}
              </a>
              <p class="muted pay-note">
                Opens the payment request in {{ payBank() }}. Check the amount, pay, then come back
                and tap "I've paid".
              </p>
            }
            <p class="how">
              {{ settings()?.pay_link ? 'Another bank? Make' : 'In your banking app, make' }} a
              transfer with these details, or scan the code.
            </p>
            <dl class="details">
              <div>
                <dt>To</dt>
                <dd>{{ settings()?.recipient }}</dd>
                <button
                  mat-icon-button
                  type="button"
                  aria-label="Copy name"
                  (click)="copy(settings()?.recipient ?? '')"
                >
                  <mat-icon>content_copy</mat-icon>
                </button>
              </div>
              <div>
                <dt>Account</dt>
                <dd class="mono">{{ formatIban(iban) }}</dd>
                <button
                  mat-icon-button
                  type="button"
                  aria-label="Copy account number"
                  (click)="copy(iban)"
                >
                  <mat-icon>content_copy</mat-icon>
                </button>
              </div>
              <div>
                <dt>Amount</dt>
                <dd>{{ amountCents() ? money(amountCents()!) : '–' }}</dd>
                <button
                  mat-icon-button
                  type="button"
                  aria-label="Copy amount"
                  [disabled]="!amountCents()"
                  (click)="copy(((amountCents() ?? 0) / 100).toFixed(2))"
                >
                  <mat-icon>content_copy</mat-icon>
                </button>
              </div>
              <div>
                <dt>Reference</dt>
                <dd>{{ reference() }}</dd>
                <button
                  mat-icon-button
                  type="button"
                  aria-label="Copy reference"
                  (click)="copy(reference())"
                >
                  <mat-icon>content_copy</mat-icon>
                </button>
              </div>
            </dl>

            @if (qrData(); as data) {
              <div class="qr">
                <app-payment-qr [data]="data" label="Payment QR code for your banking app" />
                <span class="muted">
                  Scan with your banking app (on another phone or a computer screen)
                </span>
              </div>
            }

            <button
              mat-flat-button
              type="button"
              class="paid-button"
              [disabled]="!amountCents() || busy()"
              (click)="reportPaid()"
            >
              <mat-icon>check</mat-icon>
              I've paid {{ amountCents() ? money(amountCents()!) : '' }}
            </button>
          </mat-card-content>
        </mat-card>
      } @else {
        <mat-card appearance="outlined">
          <mat-card-content>
            @if (isAdmin()) {
              <p>Add your bank account so members can pay into the fund.</p>
              <button mat-flat-button type="button" (click)="openSettings()">
                <mat-icon>settings</mat-icon>
                Set up the fund
              </button>
            } @else {
              <p class="muted">The fund isn't set up yet. An admin adds the bank account.</p>
            }
          </mat-card-content>
        </mat-card>
      }

      @if (settings()?.monthly_cents) {
        <mat-card appearance="outlined">
          <mat-card-header>
            <mat-icon mat-card-avatar>calendar_month</mat-icon>
            <mat-card-title>{{ thisMonthLabel() }}</mat-card-title>
            <mat-card-subtitle>
              {{ money(settings()!.monthly_cents!) }} each · {{ paidCount() }} of
              {{ monthRows().length }} paid
            </mat-card-subtitle>
          </mat-card-header>
          <mat-card-content>
            <ul class="month">
              @for (r of monthRows(); track r.id) {
                <li>
                  <a [routerLink]="['/members', r.id]">{{ r.name }}</a>
                  <span class="state" [class.paid]="r.state === 'paid'">
                    @switch (r.state) {
                      @case ('paid') {
                        <mat-icon inline>check_circle</mat-icon>
                        Paid
                      }
                      @case ('pending') {
                        <mat-icon inline>hourglass_top</mat-icon>
                        Waiting
                      }
                      @default {
                        Not yet
                      }
                    }
                  </span>
                </li>
              }
            </ul>
          </mat-card-content>
        </mat-card>
      }

      @if (isAdmin() && memberRows().length) {
        <mat-card appearance="outlined" class="fund-members">
          <mat-card-header>
            <mat-icon mat-card-avatar>groups</mat-icon>
            <mat-card-title>Members</mat-card-title>
            <mat-card-subtitle>Only admins see this · tap a person to edit</mat-card-subtitle>
          </mat-card-header>
          <mat-card-content>
            <div class="fm-row fm-head" aria-hidden="true">
              <span class="fm-name">Name</span>
              <span>Starter's fee</span>
              <span>Amount</span>
            </div>
            <ul class="fm-list">
              @for (r of memberRows(); track r.row.user_id) {
                <li>
                  <button type="button" class="fm-row" (click)="editMember(r.name, r.row)">
                    <span class="fm-name">
                      {{ r.name }}
                      @if (r.hint) {
                        <small class="fm-hint">{{ r.hint }}</small>
                      }
                    </span>
                    <span [class.fm-missing]="r.row.starter_fee_cents == null">
                      {{
                        r.row.starter_fee_cents == null
                          ? 'Not paid'
                          : money(r.row.starter_fee_cents)
                      }}
                    </span>
                    <span>
                      {{ signedMoney(r.amount) }}
                      @if (r.row.adjustment_cents) {
                        <small class="fm-hint">
                          incl. {{ signedMoney(r.row.adjustment_cents, true) }}
                        </small>
                      }
                    </span>
                  </button>
                </li>
              }
            </ul>
            <div class="fm-row fm-total">
              <span class="fm-name">Total</span>
              <span>{{ money(memberTotals().fees) }}</span>
              <span>{{ signedMoney(memberTotals().amount) }}</span>
            </div>
          </mat-card-content>
        </mat-card>
      }

      @if (rules().length) {
        <mat-card appearance="outlined" class="rules">
          <mat-card-header>
            <mat-icon mat-card-avatar>gavel</mat-icon>
            <mat-card-title>Fund rules</mat-card-title>
          </mat-card-header>
          <mat-card-content>
            <ol>
              @for (r of shownRules(); track $index) {
                <li>
                  @if (r.head) {
                    <strong>{{ r.head }}</strong>
                  }
                  {{ r.body }}
                </li>
              }
            </ol>
            @if (rules().length > 3) {
              <button mat-button type="button" (click)="rulesOpen.set(!rulesOpen())">
                <mat-icon>{{ rulesOpen() ? 'expand_less' : 'expand_more' }}</mat-icon>
                {{ rulesOpen() ? 'Show less' : 'Show all ' + rules().length + ' rules' }}
              </button>
            }
          </mat-card-content>
        </mat-card>
      }

      <section class="history">
        <div class="history-head">
          <h2>Payments and expenses</h2>
          @if (isAdmin()) {
            <button mat-stroked-button type="button" [matMenuTriggerFor]="addMenu">
              <mat-icon>add</mat-icon>
              Add
            </button>
            <mat-menu #addMenu="matMenu">
              <button mat-menu-item type="button" (click)="addEntry('expense')">
                <mat-icon>shopping_cart</mat-icon>
                Expense
              </button>
              <button mat-menu-item type="button" (click)="addEntry('contribution')">
                <mat-icon>savings</mat-icon>
                Payment (cash or other)
              </button>
            </mat-menu>
          }
        </div>
        @if (lines().length) {
          <mat-card appearance="outlined">
            <ul class="lines">
              @for (l of lines(); track l.e.id) {
                <li [class.dim]="l.e.status !== 'confirmed'">
                  <mat-icon class="kind" [class.out]="l.out" aria-hidden="true">
                    {{ l.out ? 'shopping_cart' : 'savings' }}
                  </mat-icon>
                  <span class="who">
                    <span>{{ l.title }}</span>
                    <span class="muted">{{ l.sub }}</span>
                  </span>
                  <span class="amount" [class.out]="l.out">{{ l.amount }}</span>
                  @if (l.e.receipt_path || canRemove(l.e)) {
                    <button
                      mat-icon-button
                      type="button"
                      aria-label="More"
                      [matMenuTriggerFor]="lineMenu"
                    >
                      <mat-icon>more_vert</mat-icon>
                    </button>
                    <mat-menu #lineMenu="matMenu">
                      @if (l.e.receipt_path; as path) {
                        <button mat-menu-item type="button" (click)="openReceipt(path)">
                          <mat-icon>receipt_long</mat-icon>
                          See receipt
                        </button>
                      }
                      @if (canRemove(l.e)) {
                        <button mat-menu-item type="button" (click)="remove(l.e)">
                          <mat-icon>delete</mat-icon>
                          {{ l.e.status === 'pending' && !isAdmin() ? 'Take back' : 'Remove' }}
                        </button>
                      }
                    </mat-menu>
                  }
                </li>
              }
            </ul>
          </mat-card>
        } @else {
          <app-page-state kind="empty" icon="savings" title="Nothing in the fund yet" />
        }
      </section>
    }
  `,
  styles: `
    :host {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 16px;
    }
    .page-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .balance mat-card-content {
      display: grid;
      justify-items: center;
      gap: 4px;
      padding-block: 8px;
    }
    .label {
      font: var(--mat-sys-label-large);
      color: var(--mat-sys-on-surface-variant);
    }
    .total {
      font: var(--mat-sys-display-small);
      color: var(--mat-sys-primary);
    }
    .total.negative {
      color: var(--mat-sys-error);
    }
    .muted {
      color: var(--mat-sys-on-surface-variant);
      font: var(--mat-sys-body-small);
    }
    ul {
      list-style: none;
      margin: 0;
      padding: 0;
    }
    .pending li {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px 12px;
      padding-block: 8px;
    }
    .pending li + li,
    .lines li + li,
    .month li + li {
      border-block-start: 1px solid var(--mat-sys-outline-variant);
    }
    .who {
      display: grid;
      min-inline-size: 0;
    }
    .actions {
      display: flex;
      gap: 8px;
    }
    .pay-form {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr);
      gap: 12px;
      margin-block-start: 8px;
    }
    .how {
      margin: 16px 0 4px;
    }
    .fm-list {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .fm-row {
      display: grid;
      grid-template-columns: minmax(0, 1fr) 6.5em 6.5em;
      align-items: start;
      gap: 8px;
      inline-size: 100%;
      padding: 10px 0;
      border: none;
      border-block-end: 1px solid var(--mat-sys-outline-variant);
      background: none;
      color: var(--mat-sys-on-surface);
      font: var(--mat-sys-body-medium);
      text-align: start;
    }
    button.fm-row {
      cursor: pointer;
    }
    .fm-row > span:not(.fm-name) {
      text-align: end;
    }
    .fm-head {
      padding-block: 4px;
      font: var(--mat-sys-label-medium);
      color: var(--mat-sys-on-surface-variant);
    }
    .fm-total {
      border-block-end: none;
      font-weight: 600;
    }
    .fm-name {
      min-inline-size: 0;
      overflow-wrap: anywhere;
    }
    .fm-hint {
      display: block;
      font: var(--mat-sys-body-small);
      color: var(--mat-sys-on-surface-variant);
    }
    .fm-missing {
      color: var(--mat-sys-error);
    }
    .rules ol {
      display: grid;
      gap: 10px;
      margin: 8px 0;
      padding-inline-start: 20px;
      font: var(--mat-sys-body-medium);
    }
    .rules strong {
      font-weight: 600;
    }
    .pay-link {
      inline-size: 100%;
      margin-block-start: 16px;
    }
    .pay-note {
      margin: 6px 0 0;
      font: var(--mat-sys-body-small);
    }
    .details {
      margin: 0;
    }
    .details div {
      display: grid;
      grid-template-columns: 84px minmax(0, 1fr) auto;
      align-items: center;
      gap: 8px;
    }
    .details dt {
      color: var(--mat-sys-on-surface-variant);
      font: var(--mat-sys-body-small);
    }
    .details dd {
      margin: 0;
      overflow-wrap: anywhere;
    }
    .mono {
      font-variant-numeric: tabular-nums;
      letter-spacing: 0.02em;
    }
    .qr {
      display: grid;
      justify-items: center;
      gap: 6px;
      margin-block: 12px;
      text-align: center;
    }
    .paid-button {
      inline-size: 100%;
      margin-block-start: 8px;
    }
    .month li {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding-block: 8px;
    }
    .month a {
      color: inherit;
      text-decoration: none;
    }
    .state {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font: var(--mat-sys-body-small);
      color: var(--mat-sys-on-surface-variant);
    }
    .state.paid {
      color: var(--mat-sys-primary);
    }
    .history {
      display: grid;
      gap: 8px;
    }
    .history-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .history h2 {
      margin: 0;
      font: var(--mat-sys-title-medium);
    }
    .lines li {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 10px 8px 10px 16px;
      min-block-size: 48px;
    }
    .lines li.dim {
      opacity: 0.6;
    }
    .lines .who {
      flex: 1;
    }
    .kind {
      color: var(--mat-sys-primary);
      flex: none;
    }
    .kind.out,
    .amount.out {
      color: var(--mat-sys-error);
    }
    .amount {
      font-weight: 500;
      white-space: nowrap;
    }
  `,
})
export class FundPage {
  private readonly club = inject(ClubService);
  private readonly api = inject(FundData);
  private readonly membersData = inject(MembersData);
  private readonly notify = inject(NotifyService);
  private readonly dialog = inject(MatDialog);

  protected readonly money = money;
  /** "€12", "−€3"; with `plus`, "+€20" for positive amounts. */
  protected signedMoney(cents: number, plus = false): string {
    if (cents < 0) return '−' + money(-cents);
    return (plus ? '+' : '') + money(cents);
  }
  protected readonly fundMembers = signal<FundMemberRow[]>([]);
  protected readonly memberRows = computed(() => {
    const now = Date.now();
    const pendingBy = new Map<string, number>();
    for (const e of this.entries()) {
      if (e.kind === 'contribution' && e.status === 'pending' && e.user_id) {
        pendingBy.set(e.user_id, Math.max(pendingBy.get(e.user_id) ?? 0, Date.parse(e.created_at)));
      }
    }
    return this.fundMembers()
      .map((row) => {
        const m = this.names().get(row.user_id);
        const opened = row.link_opened_at ? Date.parse(row.link_opened_at) : 0;
        const after = Math.max(
          row.last_paid_at ? Date.parse(row.last_paid_at) : 0,
          pendingBy.get(row.user_id) ?? 0,
        );
        // Opened the link in the last 30 days but nothing paid or reported since: a reminder hint.
        const hint =
          opened && opened > after && now - opened < 30 * 86_400_000
            ? `Opened the payment link ${shortAgo(opened, now)} ago · no payment yet`
            : '';
        return {
          row,
          name: m ? displayName(m.profile) : 'Former member',
          amount: row.paid_cents + row.adjustment_cents,
          hint,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  });
  protected readonly memberTotals = computed(() => {
    let fees = 0;
    let amount = 0;
    for (const r of this.memberRows()) {
      fees += r.row.starter_fee_cents ?? 0;
      amount += r.amount;
    }
    return { fees, amount };
  });
  /** One rule per line; a short opening phrase ("Fondo nuosavybė." / "Kas yra …:") is bold. */
  protected readonly rules = computed(() =>
    (this.settings()?.rules ?? '')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const m = /^(.{3,60}?[.:])\s+(.*)$/.exec(line);
        return m ? { head: m[1], body: m[2] } : { head: '', body: line };
      }),
  );
  protected readonly rulesOpen = signal(false);
  protected readonly shownRules = computed(() =>
    this.rulesOpen() ? this.rules() : this.rules().slice(0, 3),
  );
  /** "Swedbank" for a Swedbank link, otherwise "your bank". */
  protected readonly payBank = computed(() => {
    const link = this.settings()?.pay_link ?? '';
    try {
      return new URL(link).hostname.includes('swedbank') ? 'Swedbank' : 'your bank';
    } catch {
      return 'your bank';
    }
  });
  protected readonly payLabel = computed(() =>
    this.payBank() === 'Swedbank' ? 'Pay with Swedbank' : 'Open the payment link',
  );
  protected readonly formatIban = formatIban;
  protected readonly isAdmin = this.club.isAdmin;
  private readonly myId = computed(() => this.club.membership()?.user_id ?? null);

  protected readonly settings = signal<FundSettings | null>(null);
  protected readonly entries = signal<FundEntry[]>([]);
  protected readonly members = signal<MemberRow[]>([]);
  protected readonly loaded = signal(false);
  protected readonly error = signal(false);
  protected readonly busy = signal(false);

  private readonly thisMonth = localDate().slice(0, 7) + '-01';
  protected readonly thisMonthLabel = computed(() => monthLabel(this.thisMonth));
  protected readonly months = computed(() =>
    [-2, -1, 0, 1, 2].map((n) => {
      const value = addMonths(this.thisMonth, n);
      return { value, label: monthLabel(value) };
    }),
  );
  protected readonly period = signal(this.thisMonth);
  protected readonly amountText = signal('');
  protected readonly amountCents = computed(() => parseMoney(this.amountText()));

  private readonly names = computed(() => {
    const m = new Map<string, MemberRow>();
    for (const r of this.members()) m.set(r.user_id, r);
    return m;
  });

  protected readonly totals = computed(() => {
    let paidIn = 0;
    let spent = 0;
    let pending = 0;
    for (const e of this.entries()) {
      if (e.status === 'pending' && e.kind === 'contribution') pending += e.amount_cents;
      if (e.status !== 'confirmed') continue;
      if (e.kind === 'contribution') paidIn += e.amount_cents;
      else spent += e.amount_cents;
    }
    return { paidIn, spent, pending, balance: paidIn - spent };
  });

  protected readonly reference = computed(() => {
    const me = this.names().get(this.myId() ?? '');
    return `GangGang ${me ? shortName(me.profile) : ''} ${monthLabel(this.period())}`.replace(
      /\s+/g,
      ' ',
    );
  });

  protected readonly qrData = computed(() => {
    const s = this.settings();
    const cents = this.amountCents();
    if (!s?.iban || !s.recipient || !cents) return null;
    return epcPayload({ iban: s.iban, name: s.recipient, cents, reference: this.reference() });
  });

  protected readonly myStatus = computed(() => {
    const mine = this.entries().filter(
      (e) =>
        e.kind === 'contribution' &&
        e.user_id === this.myId() &&
        e.period === this.period() &&
        e.status !== 'rejected',
    );
    const label = monthLabel(this.period());
    if (mine.some((e) => e.status === 'confirmed')) return `You've paid for ${label} ✓`;
    if (mine.length) return `Your ${label} payment is waiting for confirmation`;
    return `Not paid for ${label} yet`;
  });

  protected readonly monthRows = computed(() =>
    this.members()
      .filter((m) => m.status === 'active')
      .map((m) => {
        const paid = this.entries().filter(
          (e) =>
            e.kind === 'contribution' && e.user_id === m.user_id && e.period === this.thisMonth,
        );
        const state = paid.some((e) => e.status === 'confirmed')
          ? 'paid'
          : paid.some((e) => e.status === 'pending')
            ? 'pending'
            : 'none';
        return {
          id: m.user_id,
          name: m.user_id === this.myId() ? 'You' : displayName(m.profile),
          state,
        };
      })
      .sort((a, b) =>
        a.state === b.state ? a.name.localeCompare(b.name) : a.state === 'none' ? -1 : 1,
      ),
  );
  protected readonly paidCount = computed(
    () => this.monthRows().filter((r) => r.state === 'paid').length,
  );

  protected readonly lines = computed<Line[]>(() =>
    this.entries().map((e) => {
      const who = e.user_id ? this.names().get(e.user_id) : null;
      const name = e.user_id === this.myId() ? 'You' : who ? displayName(who.profile) : 'Someone';
      const when = formatClubInstant(e.created_at, { day: 'numeric', month: 'short' });
      const out = e.kind === 'expense';
      const state =
        e.status === 'pending' ? ' · waiting' : e.status === 'rejected' ? ' · not found' : '';
      return {
        e,
        out,
        title: out ? (e.note ?? 'Expense') : name,
        sub: out
          ? when + state
          : [e.period ? monthLabel(e.period) : null, e.note, when].filter(Boolean).join(' · ') +
            state,
        amount: (out ? '−' : '+') + money(e.amount_cents),
      };
    }),
  );
  protected readonly pending = computed(() => this.lines().filter((l) => l.e.status === 'pending'));

  constructor() {
    effect(() => {
      if (this.club.clubId()) void this.load();
    });
  }

  async load(): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId) return;
    try {
      const [settings, entries, members] = await Promise.all([
        this.api.settings(clubId),
        this.api.entries(clubId),
        this.membersData.list(clubId, ['active', 'paused']),
      ]);
      this.settings.set(settings);
      this.entries.set(entries);
      this.members.set(members);
      this.fundMembers.set(this.isAdmin() ? await this.api.memberSummary(clubId) : []);
      if (!this.amountText() && settings?.monthly_cents) {
        this.amountText.set((settings.monthly_cents / 100).toString());
      }
      this.error.set(false);
    } catch (e) {
      console.error(e);
      this.error.set(true);
    } finally {
      this.loaded.set(true);
    }
  }

  protected canRemove(e: FundEntry): boolean {
    return this.isAdmin() || (e.user_id === this.myId() && e.status === 'pending');
  }

  protected async copy(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.notify.success('Copied');
    } catch {
      this.notify.error(null, 'Could not copy. Select the text instead.');
    }
  }

  protected async reportPaid(): Promise<void> {
    const clubId = this.club.clubId();
    const cents = this.amountCents();
    if (!clubId || !cents) return;
    this.busy.set(true);
    try {
      await this.api.reportPayment(clubId, cents, this.period(), '');
      this.notify.success('Thanks! An admin confirms it when it reaches the bank.');
      await this.load();
    } catch (e) {
      this.notify.error(e, 'Could not save it.');
    } finally {
      this.busy.set(false);
    }
  }

  protected async review(e: FundEntry, confirm: boolean): Promise<void> {
    try {
      await this.api.review(e.id, confirm);
      this.notify.success(confirm ? 'Payment confirmed' : 'Marked as not found');
      await this.load();
    } catch (err) {
      this.notify.error(err, 'Could not update it.');
    }
  }

  protected async remove(e: FundEntry): Promise<void> {
    const ok = await confirmAction(this.dialog, {
      title:
        e.status === 'pending' && !this.isAdmin()
          ? 'Take back this payment?'
          : 'Remove this entry?',
      message: 'It disappears from the fund for everyone.',
      confirmLabel: 'Remove',
    });
    if (!ok) return;
    try {
      await this.api.remove(e.id);
      await this.load();
    } catch (err) {
      this.notify.error(err, 'Could not remove it.');
    }
  }

  protected async openReceipt(path: string): Promise<void> {
    const url = await this.api.receiptUrl(path);
    if (url) window.open(url, '_blank', 'noopener');
    else this.notify.error(null, 'Could not open the receipt.');
  }

  protected linkOpened(): void {
    const clubId = this.club.clubId();
    if (clubId) void this.api.linkOpened(clubId).catch(() => undefined);
  }

  protected editMember(name: string, row: FundMemberRow): void {
    const clubId = this.club.clubId();
    if (!clubId) return;
    this.dialog
      .open<FundMemberDialog, FundMemberData>(FundMemberDialog, {
        data: { clubId, name, row },
        width: '420px',
        maxWidth: '94vw',
      })
      .afterClosed()
      .subscribe((saved) => saved && void this.load());
  }

  protected openSettings(): void {
    const clubId = this.club.clubId();
    if (!clubId) return;
    this.dialog
      .open<FundSettingsDialog, FundSettingsData>(FundSettingsDialog, {
        data: { clubId, current: this.settings() },
        width: '420px',
      })
      .afterClosed()
      .subscribe((saved) => saved && void this.load());
  }

  protected addEntry(kind: 'contribution' | 'expense'): void {
    const clubId = this.club.clubId();
    if (!clubId) return;
    this.dialog
      .open<FundEntryDialog, FundEntryData>(FundEntryDialog, {
        data: {
          clubId,
          kind,
          members: this.members().map((m) => ({ id: m.user_id, name: displayName(m.profile) })),
          months: this.months(),
          monthlyCents: this.settings()?.monthly_cents ?? null,
        },
        width: '420px',
      })
      .afterClosed()
      .subscribe((saved) => saved && void this.load());
  }
}
