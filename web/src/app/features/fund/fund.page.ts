import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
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
  FUND_PAGE_SIZE,
  formatIban,
  money,
  parseMoney,
  type FundEntry,
  type FundSettings,
  type FundSnapshot,
} from './fund.data';
import { finishFundRequest, fundRequestKey, FundJournalError } from './fund-request';
import { reconciledFundMessage, recoverFundRequest } from './fund-recovery';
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

    @if (!session.current()) {
      <app-page-state kind="loading" />
    } @else if (error()) {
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
                  (input)="editAmount($any($event.target).value)"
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

            <p class="how">
              In your banking app, make a transfer with these details, or scan the code.
            </p>
            <dl class="details">
              <div>
                <dt>To</dt>
                <dd>{{ settings()?.recipient }}</dd>
                <button
                  mat-icon-button
                  type="button"
                  aria-label="Copy name"
                  (click)="copyDestination('recipient')"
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
                  (click)="copyDestination('iban')"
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
            } @else {
              <button
                mat-stroked-button
                type="button"
                [disabled]="!amountCents()"
                (click)="showQr()"
              >
                Show payment QR code
              </button>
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
          @if (hasMore()) {
            <button mat-button type="button" [disabled]="!canLoadMore()" (click)="loadMore()">
              Load older entries
            </button>
          }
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
  private readonly lifecycle = inject(DestroyRef);
  protected readonly session = this.api.session(this.lifecycle);
  private loadRevision = 0;
  private settingsRevision = 0;
  private amountEdited = false;
  private readonly reportAttempts = new Map<string, string>();
  private readonly qrVisible = signal(false);
  private qrTimer?: ReturnType<typeof setTimeout>;

  protected readonly money = money;
  protected readonly formatIban = formatIban;
  protected readonly isAdmin = this.club.isAdmin;
  private readonly myId = computed(() => this.club.membership()?.user_id ?? null);

  protected readonly settings = signal<FundSettings | null>(null);
  protected readonly entries = signal<FundEntry[]>([]);
  protected readonly hasMore = signal(false);
  protected readonly loadingMore = signal(false);
  private readonly refreshing = signal(false);
  private readonly snapshot = signal<FundSnapshot | null>(null);
  private readonly selectedMonth = signal<{ period: string; entries: FundEntry[] } | null>(null);
  protected readonly members = signal<MemberRow[]>([]);
  protected readonly loaded = signal(false);
  protected readonly error = signal(false);
  protected readonly canLoadMore = computed(
    () => this.hasMore() && !this.refreshing() && !this.loadingMore() && !this.error(),
  );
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
    const data = this.snapshot();
    const paidIn = data?.paid_in_cents ?? 0;
    const spent = data?.spent_cents ?? 0;
    const pending = data?.pending_cents ?? 0;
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
    if (!this.qrVisible() || !s?.iban || !s.recipient || !cents) return null;
    return epcPayload({ iban: s.iban, name: s.recipient, cents, reference: this.reference() });
  });

  protected readonly myStatus = computed(() => {
    const selection = this.selectedMonth();
    if (selection?.period !== this.period()) return 'Checking payment status…';
    const mine = selection.entries.filter(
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
        const paid = (this.snapshot()?.month_entries ?? []).filter(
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

  protected readonly lines = computed(() => this.entries().map((entry) => this.line(entry)));

  private line(e: FundEntry): Line {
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
  }

  protected readonly pending = computed(() =>
    (this.snapshot()?.month_entries ?? [])
      .filter((entry) => entry.status === 'pending')
      .map((entry) => this.line(entry)),
  );

  constructor() {
    effect(() => {
      const clubId = this.club.clubId();
      const period = this.period();
      if (clubId && this.session.current()) untracked(() => void this.load(clubId, period));
    });
    const resume = () => {
      this.qrVisible.set(false);
      if (document.visibilityState === 'visible' && this.session.current()) void this.load();
    };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    this.lifecycle.onDestroy(() => {
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
      clearTimeout(this.qrTimer);
    });
  }

  async load(clubId = this.club.clubId(), period = this.period()): Promise<void> {
    if (!clubId || !this.session.current()) return;
    const revision = ++this.loadRevision;
    const current = () =>
      this.session.current() && clubId === this.club.clubId() && revision === this.loadRevision;
    this.qrVisible.set(false);
    this.refreshing.set(true);
    this.loadingMore.set(false);
    try {
      const snapshot = this.api.snapshot(clubId, this.thisMonth, this.session);
      const [entries, members, month, selected] = await Promise.all([
        this.api.entries(clubId, this.session),
        this.membersData.list(clubId, ['active', 'paused']),
        snapshot,
        period === this.thisMonth ? snapshot : this.api.snapshot(clubId, period, this.session),
        this.refreshSettings(clubId),
      ]);
      if (!current()) return;
      this.entries.set(entries);
      this.hasMore.set(entries.length === FUND_PAGE_SIZE);
      this.snapshot.set(month);
      this.selectedMonth.set({ period, entries: selected.month_entries });
      this.members.set(members);
      this.error.set(false);
    } catch {
      if (current()) this.error.set(true);
    } finally {
      if (current()) {
        this.loaded.set(true);
        this.refreshing.set(false);
      }
    }
  }

  protected async loadMore(): Promise<void> {
    const clubId = this.club.clubId();
    const before = this.entries().at(-1);
    if (!clubId || !before || !this.canLoadMore() || !this.session.current()) return;
    const revision = this.loadRevision;
    const current = () =>
      this.session.current() && clubId === this.club.clubId() && revision === this.loadRevision;
    this.loadingMore.set(true);
    try {
      const page = await this.api.entries(clubId, this.session, before);
      if (!current()) return;
      this.entries.update((entries) => [...entries, ...page]);
      this.hasMore.set(page.length === FUND_PAGE_SIZE);
    } catch (error) {
      if (current()) this.notify.error(error, 'Could not load older entries.');
    } finally {
      if (current()) this.loadingMore.set(false);
    }
  }

  private async refreshSettings(clubId: string): Promise<FundSettings | null> {
    const revision = ++this.settingsRevision;
    const current = () =>
      this.session.current() && clubId === this.club.clubId() && revision === this.settingsRevision;
    try {
      const settings = await this.api.settings(clubId, this.session);
      if (!current()) return null;
      this.settings.set(settings);
      if (!this.amountEdited)
        this.amountText.set(
          settings?.monthly_cents ? (settings.monthly_cents / 100).toString() : '',
        );
      return settings;
    } catch (error) {
      if (current()) {
        this.settings.set(null);
        this.qrVisible.set(false);
      }
      throw error;
    }
  }

  protected editAmount(value: string): void {
    this.amountEdited = true;
    this.amountText.set(value);
  }

  protected async copyDestination(field: 'iban' | 'recipient'): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId || !this.session.current()) return;
    try {
      const settings = await this.refreshSettings(clubId);
      const value = settings?.[field];
      if (value) await this.copy(value);
    } catch {
      if (this.session.current()) this.notify.error(null, 'Could not refresh the payment details.');
    }
  }

  protected async showQr(): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId || !this.session.current()) return;
    try {
      const settings = await this.refreshSettings(clubId);
      if (!settings?.iban || !this.session.current() || document.visibilityState === 'hidden')
        return;
      this.qrVisible.set(true);
      clearTimeout(this.qrTimer);
      this.qrTimer = setTimeout(() => this.qrVisible.set(false), 60_000);
    } catch {
      if (this.session.current()) this.notify.error(null, 'Could not refresh the payment details.');
    }
  }

  protected canRemove(e: FundEntry): boolean {
    return this.isAdmin() || (e.user_id === this.myId() && e.status === 'pending');
  }

  protected async copy(text: string): Promise<void> {
    if (!this.session.current()) return;
    try {
      await navigator.clipboard.writeText(text);
      if (this.session.current()) this.notify.success('Copied');
    } catch {
      if (this.session.current())
        this.notify.error(null, 'Could not copy. Select the text instead.');
    }
  }

  protected async reportPaid(): Promise<void> {
    const clubId = this.club.clubId();
    const cents = this.amountCents();
    const user = this.session.userId;
    if (!clubId || !cents || !user || this.busy() || !this.session.current()) return;
    const period = this.period();
    const current = () => this.session.current() && this.club.clubId() === clubId;
    this.busy.set(true);
    try {
      const key = await fundRequestKey(user, ['report', clubId, cents, period]);
      if (!current()) return;
      const recovery = await recoverFundRequest(
        this.dialog,
        key,
        null,
        this.reportAttempts.get(key[2]),
        current,
      );
      if (!recovery || !current()) return;
      const { request, reconciled } = recovery;
      this.reportAttempts.set(key[2], request.id);
      await this.api.reportPayment(clubId, cents, period, request.id, this.session);
      await finishFundRequest(key, request.id);
      if (!current()) return;
      this.notify.success(
        reconciled
          ? reconciledFundMessage
          : 'Thanks! An admin confirms it when it reaches the bank.',
      );
      await this.load();
    } catch (e) {
      if (this.session.current())
        this.notify.error(
          null,
          e instanceof FundJournalError
            ? e.message
            : 'Could not confirm the report. Retry with the same details or check the ledger.',
        );
    } finally {
      this.busy.set(false);
    }
  }

  protected async review(e: FundEntry, confirm: boolean): Promise<void> {
    if (!this.session.current()) return;
    try {
      await this.api.review(e.id, confirm, this.session);
      if (!this.session.current()) return;
      this.notify.success(confirm ? 'Payment confirmed' : 'Marked as not found');
      await this.load();
    } catch (err) {
      if (this.session.current()) this.notify.error(err, 'Could not update it.');
    }
  }

  protected async remove(e: FundEntry): Promise<void> {
    if (!this.session.current()) return;
    const ok = await confirmAction(this.dialog, {
      title:
        e.status === 'pending' && !this.isAdmin()
          ? 'Take back this payment?'
          : 'Remove this entry?',
      message: 'It disappears from the fund for everyone.',
      confirmLabel: 'Remove',
    });
    if (!ok || !this.session.current()) return;
    try {
      await this.api.remove(e.id, this.session);
      if (this.session.current()) await this.load();
    } catch (err) {
      if (this.session.current()) this.notify.error(err, 'Could not remove it.');
    }
  }

  protected async openReceipt(path: string): Promise<void> {
    if (!this.session.current()) return;
    try {
      const url = await this.api.receiptUrl(path, this.session);
      if (url && this.session.current()) window.open(url, '_blank', 'noopener');
    } catch {
      if (this.session.current()) this.notify.error(null, 'Could not open the receipt.');
    }
  }

  protected openSettings(): void {
    const clubId = this.club.clubId();
    if (!clubId || !this.session.current()) return;
    this.dialog
      .open<FundSettingsDialog, FundSettingsData>(FundSettingsDialog, {
        data: { clubId, current: this.settings() },
        width: '420px',
      })
      .afterClosed()
      .subscribe((saved) => saved && this.session.current() && void this.load());
  }

  protected addEntry(kind: 'contribution' | 'expense'): void {
    const clubId = this.club.clubId();
    if (!clubId || !this.session.current()) return;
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
      .subscribe((saved) => saved && this.session.current() && void this.load());
  }
}
