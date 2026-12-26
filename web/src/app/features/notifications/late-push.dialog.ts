import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { AuthService } from '../../core/auth.service';
import { NotifyService } from '../../core/notify.service';
import { isIos } from '../../core/install.service';
import { NotificationsData, type PushDelayStatus } from './notifications.data';

export type PhoneKind = 'samsung' | 'xiaomi' | 'android' | 'iphone';

export interface LatePushData {
  /** Typical delay of late notifications, in minutes (from the server), if known. */
  lateMinutes: number | null;
  /** Shown automatically (offers "Later") or opened from settings. */
  auto: boolean;
}

/** Late counts as over 2 minutes from sending to reaching the phone. */
const LATE_SECONDS = 120;

/** What kind of phone this is, as far as the browser tells (Samsung/Xiaomi need extra steps). */
export async function phoneKind(): Promise<PhoneKind | null> {
  if (isIos()) return 'iphone';
  if (!/Android/i.test(navigator.userAgent)) return null;
  let model = navigator.userAgent;
  try {
    const ua = (
      navigator as Navigator & {
        userAgentData?: { getHighEntropyValues(h: string[]): Promise<{ model?: string }> };
      }
    ).userAgentData;
    const v = await ua?.getHighEntropyValues(['model']);
    if (v?.model) model = v.model;
  } catch {
    // Not available: the general Android steps.
  }
  if (/SM-|Samsung|Galaxy/i.test(model)) return 'samsung';
  if (/Redmi|POCO|Xiaomi|\bMi \d|^M2\d{3}|^2\d{5,}/i.test(model)) return 'xiaomi';
  return 'android';
}

/**
 * "Notifications arrive late": phone-specific steps to stop the phone holding them back while
 * locked (battery saving on Android; Scheduled Summary / Focus on iPhone), and a lock-screen test.
 */
@Component({
  selector: 'app-late-push-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatDialogModule, MatButtonModule, MatIconModule, MatProgressSpinnerModule],
  template: `
    <h2 mat-dialog-title>
      {{ data.auto ? 'Notifications arrive late' : 'Fix late notifications' }}
    </h2>
    <mat-dialog-content>
      @if (data.auto) {
        <p>
          Some recent notifications on your account arrived
          {{ data.lateMinutes ? 'about ' + data.lateMinutes + ' min' : 'minutes' }}
          late. If this phone is affected, try the steps below and run its own delivery test.
        </p>
      } @else {
        <p>
          If notifications only show up when you unlock the phone, the phone is holding them back.
          These settings stop that.
        </p>
      }

      @switch (kind()) {
        @case ('iphone') {
          <ol class="steps">
            <li>
              <strong>Settings → Notifications → GangGang:</strong>
              choose
              <strong>Immediate Delivery</strong>
              (not Scheduled Summary).
            </li>
            <li>
              <strong>Settings → Focus:</strong>
              in each Focus you use (Sleep, Work…), under
              <strong>Apps,</strong>
              add GangGang.
            </li>
            <li>
              <strong>Low Power Mode</strong>
              can also hold them back: turn it off to test.
            </li>
          </ol>
        }
        @case ('samsung') {
          <p class="tip">
            Fastest way in: hold the GangGang icon →
            <strong>App info</strong>
          </p>
          <ol class="steps">
            <li>
              <strong>Settings → Apps → GangGang → Battery</strong>
              →
              <strong>Unrestricted</strong>
            </li>
            <li>
              <strong>Settings → Apps → Chrome → Battery</strong>
              →
              <strong>Unrestricted</strong>
              (Chrome delivers GangGang's notifications).
            </li>
            <li>
              <strong>Settings → Battery → Background usage limits:</strong>
              take GangGang and Chrome out of
              <strong>Sleeping apps</strong>
              and
              <strong>Deep sleeping apps,</strong>
              and turn off
              <strong>Put unused apps to sleep</strong>
            </li>
          </ol>
        }
        @case ('xiaomi') {
          <p class="tip">
            Fastest way in: hold the GangGang icon →
            <strong>App info</strong>
          </p>
          <ol class="steps">
            <li>
              <strong>GangGang → Battery saver</strong>
              →
              <strong>No restrictions,</strong>
              and turn on
              <strong>Autostart</strong>
            </li>
            <li>
              The same for
              <strong>Chrome</strong>
              (it delivers GangGang's notifications):
              <strong>No restrictions</strong>
              and
              <strong>Autostart</strong>
            </li>
          </ol>
        }
        @default {
          <p class="tip">
            Fastest way in: hold the GangGang icon →
            <strong>App info</strong>
          </p>
          <ol class="steps">
            <li>
              <strong>Settings → Apps → GangGang → Battery</strong>
              →
              <strong>Unrestricted</strong>
              (or "Don't optimise").
            </li>
            <li>
              The same for
              <strong>Chrome:</strong>
              it delivers GangGang's notifications.
            </li>
            <li>
              If your phone has
              <strong>Sleeping apps</strong>
              or
              <strong>Autostart</strong>
              or
              <strong>App launch</strong>
              settings, allow GangGang and Chrome there too.
            </li>
          </ol>
        }
      }

      <section class="test" aria-live="polite">
        <h3>Check it</h3>
        @switch (testState()) {
          @case ('idle') {
            <p class="muted">
              Tap Test, lock the phone and wait. A test notification comes in about a minute.
            </p>
          }
          @case ('waiting') {
            <p class="row">
              <mat-spinner diameter="18" />
              <span>
                <strong>Lock your phone now.</strong>
                The test notification comes in about a minute; then unlock and open GangGang.
              </span>
            </p>
          }
          @case ('sent') {
            <p class="row">
              <mat-spinner diameter="18" />
              <span>
                Sent {{ sentAgo() }}. Not on this phone yet: it may still be holding it back.
              </span>
            </p>
          }
          @case ('good') {
            <p class="row good">
              <mat-icon>check_circle</mat-icon>
              <span>
                Arrived {{ lagText() }} after sending. This test reached this phone on time.
              </span>
            </p>
          }
          @case ('late') {
            <p class="row bad">
              <mat-icon>schedule</mat-icon>
              <span>
                Arrived {{ lagText() }} late. The phone is still holding notifications back: check
                the steps above, then test again.
              </span>
            </p>
          }
        }
      </section>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      @if (data.auto) {
        <button mat-button type="button" (click)="later()">Later</button>
      } @else {
        <button mat-button type="button" mat-dialog-close>Close</button>
      }
      <button
        mat-flat-button
        type="button"
        [disabled]="testing() || testState() === 'waiting' || testState() === 'sent'"
        (click)="test()"
      >
        <mat-icon>notifications_active</mat-icon>
        Test
      </button>
    </mat-dialog-actions>
  `,
  styles: `
    .steps {
      padding-inline-start: 20px;
      margin: 8px 0 12px;
    }
    .steps li {
      margin-block-end: 8px;
    }
    .tip {
      margin: 8px 0 0;
      color: var(--mat-sys-on-surface-variant);
      font: var(--mat-sys-body-small);
    }
    .test h3 {
      margin: 8px 0 4px;
      font: var(--mat-sys-title-small);
    }
    .row {
      display: flex;
      align-items: flex-start;
      gap: 8px;
    }
    .row mat-spinner,
    .row mat-icon {
      flex: none;
      margin-block-start: 1px;
    }
    .good mat-icon {
      color: var(--mat-sys-primary);
    }
    .bad mat-icon {
      color: var(--mat-sys-error);
    }
  `,
})
export class LatePushDialog {
  protected readonly data = inject<LatePushData>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<LatePushDialog>);
  private readonly api = inject(NotificationsData);
  private readonly notify = inject(NotifyService);
  private readonly auth = inject(AuthService);
  private readonly generation = this.auth.generation();
  private readonly destroyRef = inject(DestroyRef);
  private current(): boolean {
    return !this.destroyRef.destroyed && this.generation === this.auth.generation();
  }

  protected readonly kind = signal<PhoneKind>(isIos() ? 'iphone' : 'android');
  protected readonly status = signal<PushDelayStatus | null>(null);
  protected readonly testing = signal(false);
  private readonly now = signal(Date.now());
  private statusRevision = 0;
  private statusReadSequence = 0;
  private lastAppliedSequence = 0;
  private expectedTestId: string | null = null;

  /** The latest lock-screen test from the last 15 minutes, if any. */
  private readonly lastTest = computed(() => {
    const t = this.status()?.test;
    if (!t || this.now() - Date.parse(t.created_at) > 15 * 60_000) return null;
    return t;
  });
  protected readonly testState = computed<'idle' | 'waiting' | 'sent' | 'good' | 'late'>(() => {
    const t = this.lastTest();
    if (!t) return 'idle';
    if (t.reached_at && t.sent_at) return this.lagSeconds(t) <= LATE_SECONDS ? 'good' : 'late';
    if (t.sent_at) return 'sent';
    return t.status === 'pending' || t.status === 'sending' ? 'waiting' : 'idle';
  });
  protected readonly lagText = computed(() => {
    const t = this.lastTest();
    if (!t) return '';
    const s = this.lagSeconds(t);
    return s < 90 ? `${Math.max(1, Math.round(s))} s` : `${Math.round(s / 60)} min`;
  });
  protected readonly sentAgo = computed(() => {
    const t = this.lastTest();
    if (!t?.sent_at) return '';
    const s = Math.max(0, (this.now() - Date.parse(t.sent_at)) / 1000);
    return s < 90 ? `${Math.round(s)} s ago` : `${Math.round(s / 60)} min ago`;
  });

  constructor() {
    void phoneKind().then((k) => {
      if (k && this.current()) this.kind.set(k);
    });
    void this.refresh();
    // While a test is under way, check for its result (and right when the app comes back).
    const poll = setInterval(() => {
      this.now.set(Date.now());
      if (this.testState() === 'waiting' || this.testState() === 'sent') void this.refresh();
    }, 4000);
    const onVisible = () => document.visibilityState === 'visible' && void this.refresh();
    document.addEventListener('visibilitychange', onVisible);
    this.destroyRef.onDestroy(() => {
      clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisible);
    });
  }

  protected async test(): Promise<void> {
    if (!this.current() || this.testing()) return;
    this.testing.set(true);
    // An opening read or a failed refresh must never restore a previous green
    // result while a new test is in progress.
    ++this.statusRevision;
    this.expectedTestId = null;
    this.status.set(null);
    try {
      const id = await this.api.sendLockTest();
      if (!this.current()) return;
      this.expectedTestId = id;
      ++this.statusRevision;
      const now = new Date().toISOString();
      this.status.set({
        measured: 0,
        late: 0,
        last_late_at: null,
        typical_late_minutes: null,
        last_good_test_at: null,
        test: {
          id,
          created_at: now,
          due_at: null,
          sent_at: null,
          reached_at: null,
          status: 'pending',
        },
      });
      await this.refresh();
    } catch (e) {
      if (this.current()) this.notify.error(e, 'Could not start the test.');
    } finally {
      if (this.current()) this.testing.set(false);
    }
  }

  protected later(): void {
    snoozeLatePush();
    this.ref.close();
  }

  private async refresh(): Promise<void> {
    if (!this.current()) return;
    const revision = this.statusRevision;
    const sequence = ++this.statusReadSequence;
    try {
      const status = await this.api.pushDelayStatus();
      if (
        !this.current() ||
        revision !== this.statusRevision ||
        sequence < this.lastAppliedSequence ||
        (this.testing() && !this.expectedTestId)
      )
        return;
      // Another tab may start a later test. Only this test's acknowledgement
      // can complete the test the user started in this dialog.
      if (this.expectedTestId && status.test?.id !== this.expectedTestId) return;
      this.lastAppliedSequence = sequence;
      this.status.set(status);
    } catch {
      // Keep what's shown.
    }
  }

  private lagSeconds(t: NonNullable<PushDelayStatus['test']>): number {
    return Math.max(0, (Date.parse(t.reached_at!) - Date.parse(t.sent_at!)) / 1000);
  }
}

const SNOOZE_KEY = 'gg-late-push-snooze';

export function snoozeLatePush(): void {
  try {
    localStorage.setItem(SNOOZE_KEY, String(Date.now() + 24 * 3600_000));
  } catch {
    // Shown again next time.
  }
}

export function latePushSnoozed(): boolean {
  try {
    return Number(localStorage.getItem(SNOOZE_KEY) ?? 0) > Date.now();
  } catch {
    return false;
  }
}

/** Late enough to bring it up: 2+ late in 3 days, and no on-time lock test since the latest one. */
export function shouldOfferLatePushHelp(s: PushDelayStatus): boolean {
  if (s.late < 2 || !s.last_late_at) return false;
  return !s.last_good_test_at || Date.parse(s.last_good_test_at) < Date.parse(s.last_late_at);
}
