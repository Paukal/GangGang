import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { RouterLink } from '@angular/router';
import { NotifyService } from '../../core/notify.service';
import { NotificationService } from './notification.service';

export type PushPromptKind = 'ask' | 'blocked' | 'install' | 'degraded';

/** Shown on app open while notifications aren't on. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatDialogModule, MatButtonModule, MatIconModule, RouterLink],
  template: `
    @switch (kind) {
      @case ('ask') {
        <h2 mat-dialog-title>
          <mat-icon aria-hidden="true">notifications_active</mat-icon>
          Turn on notifications?
        </h2>
        <mat-dialog-content>
          <p>
            Get chat alerts and meet reminders. Chat text may appear on your lock screen by default.
            You can turn previews off in Notification settings.
          </p>
        </mat-dialog-content>
        <mat-dialog-actions align="end">
          <button mat-button type="button" mat-dialog-close>Not now</button>
          <button mat-flat-button type="button" (click)="turnOn()" [disabled]="busy()">
            Turn on
          </button>
        </mat-dialog-actions>
      }
      @case ('blocked') {
        <h2 mat-dialog-title>
          <mat-icon aria-hidden="true">notifications_off</mat-icon>
          Notifications are blocked
        </h2>
        <mat-dialog-content>
          <p>You'll miss messages and reminders. To turn them on:</p>
          <ul>
            <li>
              <strong>iPhone:</strong>
              Settings → Notifications → GangGang → Allow.
            </li>
            <li>
              <strong>Android:</strong>
              hold the GangGang icon → App info → Notifications → On.
            </li>
            <li>
              <strong>Computer:</strong>
              the lock icon next to the address → Notifications.
            </li>
          </ul>
        </mat-dialog-content>
        <mat-dialog-actions align="end">
          <button mat-flat-button type="button" mat-dialog-close>OK</button>
        </mat-dialog-actions>
      }
      @case ('install') {
        <h2 mat-dialog-title>
          <mat-icon aria-hidden="true">add_to_home_screen</mat-icon>
          Get notifications on iPhone
        </h2>
        <mat-dialog-content>
          <p>
            Add GangGang to your Home Screen: tap
            <strong>Share</strong>
            →
            <strong>Add to Home Screen</strong>
            , then open it from there and turn notifications on.
          </p>
        </mat-dialog-content>
        <mat-dialog-actions align="end">
          <button mat-flat-button type="button" mat-dialog-close>OK</button>
        </mat-dialog-actions>
      }
      @case ('degraded') {
        <h2 mat-dialog-title>
          <mat-icon aria-hidden="true">notifications_off</mat-icon>
          Push notifications need attention
        </h2>
        <mat-dialog-content>
          <p>
            This device may miss notifications. If GangGang just updated, close its older tabs and
            reload. Check Notification settings if the problem continues.
          </p>
        </mat-dialog-content>
        <mat-dialog-actions align="end">
          <button mat-button type="button" mat-dialog-close>Not now</button>
          <a mat-flat-button mat-dialog-close routerLink="/settings">Settings</a>
        </mat-dialog-actions>
      }
    }
  `,
  styles: `
    h2 {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    ul {
      margin: 0;
      padding-inline-start: 20px;
      display: grid;
      gap: 6px;
    }
    p {
      margin-block: 0 12px;
    }
  `,
})
export class PushPromptDialog {
  protected readonly kind = inject<PushPromptKind>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<PushPromptDialog>);
  private readonly service = inject(NotificationService);
  private readonly notify = inject(NotifyService);
  protected readonly busy = signal(false);

  /** The tap is the gesture iPhone needs before it may show its permission question. */
  protected async turnOn(): Promise<void> {
    this.busy.set(true);
    try {
      await this.service.enablePush();
      this.ref.close();
      if (this.service.pushState() === 'on') this.notify.success('Notifications are on');
    } catch (e) {
      this.busy.set(false);
      if (this.service.pushState() === 'denied') this.ref.close();
      else this.notify.error(e, 'Could not turn on notifications.');
    }
  }
}
