import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { NotifyService } from '../../core/notify.service';
import { NotificationService } from '../../features/notifications/notification.service';
import { isIos, isStandalone } from '../../core/install.service';

export interface WelcomeData {
  firstName: string;
}

interface Step {
  emoji: string;
  title: string;
  text: string;
}

/** First open for a new member: photo and nickname, this week, notifications. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatDialogModule, MatButtonModule, MatIconModule],
  template: `
    <div class="step" aria-live="polite">
      <div class="emoji" aria-hidden="true">{{ step().emoji }}</div>
      <h2 mat-dialog-title>{{ step().title }}</h2>
      <mat-dialog-content>
        <p>{{ step().text }}</p>
        @switch (index()) {
          @case (0) {
            <button mat-flat-button type="button" (click)="go('/profile')">
              <mat-icon>add_a_photo</mat-icon>
              Add photo and nickname
            </button>
          }
          @case (1) {
            <button mat-flat-button type="button" (click)="go('/availability')">
              <mat-icon>event_available</mat-icon>
              Fill in my week
            </button>
          }
          @case (2) {
            @if (notifications.pushState() === 'on') {
              <p class="ok">
                <mat-icon inline>check_circle</mat-icon>
                Notifications are on.
              </p>
            } @else if (needsInstall) {
              <p class="hint">
                On iPhone, first add GangGang to your Home Screen: tap
                <mat-icon inline aria-label="Share">ios_share</mat-icon>
                Share →
                <strong>Add to Home Screen</strong>
                , then open it from there.
              </p>
            } @else if (notifications.pushState() === 'off') {
              <button mat-flat-button type="button" [disabled]="busy()" (click)="turnOn()">
                <mat-icon>notifications_active</mat-icon>
                Turn on notifications
              </button>
            } @else {
              <p class="hint">You can turn them on later in Notification settings.</p>
            }
          }
        }
      </mat-dialog-content>
    </div>
    <mat-dialog-actions>
      <span class="dots" aria-hidden="true">
        @for (s of steps; track $index) {
          <span class="dot" [class.on]="$index === index()"></span>
        }
      </span>
      <span class="spacer"></span>
      @if (index() > 0) {
        <button mat-button type="button" (click)="index.set(index() - 1)">Back</button>
      } @else {
        <button mat-button type="button" mat-dialog-close>Skip</button>
      }
      @if (last()) {
        <button mat-flat-button type="button" mat-dialog-close>Let's go</button>
      } @else {
        <button mat-flat-button type="button" (click)="index.set(index() + 1)">Next</button>
      }
    </mat-dialog-actions>
  `,
  styles: `
    .step {
      text-align: center;
    }
    .emoji {
      padding-block-start: 24px;
      font-size: 48px;
      line-height: 1;
    }
    h2 {
      text-align: center;
    }
    p {
      margin: 0 0 16px;
    }
    .hint,
    .ok {
      color: var(--mat-sys-on-surface-variant);
    }
    .ok mat-icon {
      color: var(--app-online, var(--mat-sys-primary));
    }
    mat-dialog-actions {
      align-items: center;
    }
    .spacer {
      flex: 1;
    }
    .dots {
      display: flex;
      gap: 6px;
      padding-inline-start: 8px;
    }
    .dot {
      inline-size: 8px;
      block-size: 8px;
      border-radius: 50%;
      background: var(--mat-sys-outline-variant);
    }
    .dot.on {
      background: var(--mat-sys-primary);
    }
  `,
})
export class WelcomeDialog {
  private readonly data = inject<WelcomeData>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<WelcomeDialog>);
  private readonly router = inject(Router);
  private readonly notify = inject(NotifyService);
  protected readonly notifications = inject(NotificationService);
  protected readonly needsInstall = isIos() && !isStandalone();

  protected readonly steps: Step[] = [
    {
      emoji: '👋',
      title: `Welcome to GangGang${this.data.firstName ? ', ' + this.data.firstName : ''}!`,
      text: 'This is where the club plans meets, chats and shares where everyone is at. First, let people recognise you: add a photo and a nickname.',
    },
    {
      emoji: '📅',
      title: 'Fill in your week',
      text: 'Tap the days you are free. The organizer picks the best day from everyone’s answers. It takes ten seconds, and next time "Same as last week" does it in one tap.',
    },
    {
      emoji: '🔔',
      title: 'Never miss a meet',
      text: 'Get chat alerts and meet reminders. Chat text may appear on your lock screen by default. You can turn previews off in Notification settings.',
    },
  ];
  protected readonly index = signal(0);
  protected readonly step = computed(() => this.steps[this.index()]);
  protected readonly last = computed(() => this.index() === this.steps.length - 1);
  protected readonly busy = signal(false);

  protected go(url: string): void {
    this.ref.close();
    void this.router.navigateByUrl(url);
  }

  protected async turnOn(): Promise<void> {
    this.busy.set(true);
    try {
      await this.notifications.enablePush();
    } catch (e) {
      this.notify.error(e, 'Notifications could not be turned on.');
    } finally {
      this.busy.set(false);
    }
  }
}
