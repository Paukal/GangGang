import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatIconModule } from '@angular/material/icon';
import { NotifyService } from '../../core/notify.service';
import { PageState } from '../../shared/ui/page-state';
import { ChatData } from '../chat/chat.data';
import { ChatService } from '../chat/chat.service';
import { NotificationService } from './notification.service';
import { CATEGORY_GROUPS, NotificationsData } from './notifications.data';

interface Pref {
  in_app: boolean;
  push: boolean;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    MatButtonModule,
    MatCardModule,
    MatCheckboxModule,
    MatIconModule,
    PageState,
  ],
  template: `
    <header class="page-header">
      <h1>Notification settings</h1>
    </header>

    <mat-card appearance="outlined">
      <mat-card-header>
        <mat-icon mat-card-avatar>phone_iphone</mat-icon>
        <mat-card-title>Push on this device</mat-card-title>
      </mat-card-header>
      <mat-card-content>
        @switch (service.pushState()) {
          @case ('on') {
            <p>This device gets push notifications.</p>
            <div class="push-actions">
              <button mat-flat-button type="button" (click)="test()" [disabled]="busy()">
                <mat-icon>send</mat-icon>
                Send test notification
              </button>
              <button mat-stroked-button type="button" (click)="disable()" [disabled]="busy()">
                Turn off
              </button>
            </div>
          }
          @case ('off') {
            <p>Get reminders and messages on this device, even when the app is closed.</p>
            <button mat-flat-button type="button" (click)="enable()" [disabled]="busy()">
              <mat-icon>notifications_active</mat-icon>
              Turn on
            </button>
          }
          @case ('denied') {
            <p>
              Notifications are blocked for this site. Allow them in your browser's site settings,
              then come back.
            </p>
          }
          @case ('not-configured') {
            <p class="muted">Push isn't set up on this server yet.</p>
          }
          @default {
            @if (isIos) {
              <p>
                On iPhone and iPad, push works after you add GangGang to your Home Screen: tap
                <strong>Share</strong>
                →
                <strong>Add to Home Screen</strong>
                , then open it from there.
              </p>
            } @else {
              <p class="muted">
                This browser doesn't support push notifications here. Installed apps and recent
                Chrome, Edge, Firefox and Safari do.
              </p>
            }
          }
        }
      </mat-card-content>
    </mat-card>

    @if (error()) {
      <app-page-state kind="error" title="Couldn't load your settings" (retry)="load()" />
    } @else if (prefs(); as p) {
      <mat-card appearance="outlined">
        <mat-card-header>
          <mat-icon mat-card-avatar>tune</mat-icon>
          <mat-card-title>What to notify me about</mat-card-title>
        </mat-card-header>
        <mat-card-content>
          <table class="prefs">
            <thead>
              <tr>
                <th scope="col"><span class="visually-hidden">Category</span></th>
                <th scope="col">In app</th>
                <th scope="col">Push</th>
              </tr>
            </thead>
            @for (group of groups; track group.title) {
              <tbody>
                <tr>
                  <th colspan="3" scope="colgroup" class="group">{{ group.title }}</th>
                </tr>
                @for (item of group.items; track item.key) {
                  @let pref = p[item.key] ?? defaults;
                  <tr>
                    <th scope="row">{{ item.label }}</th>
                    <td>
                      @if (item.key !== 'chat_message') {
                        <mat-checkbox
                          [checked]="pref.in_app"
                          (change)="set(item.key, $event.checked, pref.push)"
                          [aria-label]="item.label + ' in app'"
                        />
                      } @else {
                        <span class="muted" title="Unread counts show in Chat">·</span>
                      }
                    </td>
                    <td>
                      <mat-checkbox
                        [checked]="pref.push"
                        (change)="set(item.key, pref.in_app, $event.checked)"
                        [aria-label]="item.label + ' push'"
                      />
                    </td>
                  </tr>
                }
              </tbody>
            }
          </table>
        </mat-card-content>
      </mat-card>
    } @else {
      <app-page-state kind="loading" />
    }

    @if (mutedChannels().length) {
      <mat-card appearance="outlined">
        <mat-card-header>
          <mat-icon mat-card-avatar>notifications_off</mat-icon>
          <mat-card-title>Muted channels</mat-card-title>
        </mat-card-header>
        <mat-card-content>
          <ul class="muted-list">
            @for (c of mutedChannels(); track c.id) {
              <li>
                <a [routerLink]="['/chat', c.slug]">{{ c.name }}</a>
                <button mat-button type="button" (click)="unmute(c.id)">Unmute</button>
              </li>
            }
          </ul>
        </mat-card-content>
      </mat-card>
    }
  `,
  styles: `
    .push-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    :host {
      display: grid;
      gap: 16px;
    }
    mat-card-content p {
      margin-block: 8px 12px;
    }
    .prefs {
      inline-size: 100%;
      border-collapse: collapse;
    }
    .prefs th,
    .prefs td {
      padding: 6px 4px;
      line-height: 1.3;
      text-align: start;
      font: var(--mat-sys-body-medium);
    }
    .prefs thead th,
    .prefs td {
      text-align: center;
      inline-size: 72px;
    }
    .prefs thead th {
      font: var(--mat-sys-label-medium);
      color: var(--mat-sys-on-surface-variant);
    }
    .group {
      padding-block-start: 16px !important;
      font: var(--mat-sys-title-small) !important;
    }
    .muted-list {
      list-style: none;
      margin: 0;
      padding: 0;
    }
    .muted-list li {
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .visually-hidden {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
  `,
})
export class SettingsPage {
  private readonly data = inject(NotificationsData);
  private readonly chatData = inject(ChatData);
  private readonly chat = inject(ChatService);
  private readonly notify = inject(NotifyService);
  protected readonly service = inject(NotificationService);

  protected readonly groups = CATEGORY_GROUPS;
  protected readonly defaults: Pref = { in_app: true, push: true };
  protected readonly prefs = signal<Partial<Record<string, Pref>> | null>(null);
  protected readonly error = signal(false);
  protected readonly busy = signal(false);
  protected readonly mutedChannels = computed(() =>
    (this.chat.channels() ?? []).filter((c) => c.muted),
  );
  protected readonly isIos = /iPad|iPhone|iPod/.test(navigator.userAgent);

  constructor() {
    void this.load();
    void this.service.refreshPushState();
    void this.chat.refresh();
  }

  async load(): Promise<void> {
    try {
      const rows = await this.data.preferences();
      this.prefs.set(
        Object.fromEntries(rows.map((r) => [r.category, { in_app: r.in_app, push: r.push }])),
      );
      this.error.set(false);
    } catch (e) {
      console.error(e);
      this.error.set(true);
    }
  }

  async set(category: string, inApp: boolean, push: boolean): Promise<void> {
    const before = this.prefs();
    this.prefs.update((p) => ({ ...p, [category]: { in_app: inApp, push } }));
    try {
      await this.data.setPreference(category, inApp, push);
    } catch (e) {
      this.prefs.set(before);
      this.notify.error(e, 'Could not save the setting.');
    }
  }

  async enable(): Promise<void> {
    this.busy.set(true);
    try {
      await this.service.enablePush();
      this.notify.success('Push notifications are on for this device');
    } catch (e) {
      await this.service.refreshPushState();
      if (this.service.pushState() !== 'denied')
        this.notify.error(e, 'Could not turn on push notifications.');
    } finally {
      this.busy.set(false);
    }
  }

  /** Sends a push to all of my devices so I can check they get it. */
  async test(): Promise<void> {
    this.busy.set(true);
    try {
      await this.data.sendTestPush();
      this.notify.success('Test sent. It should arrive within a few seconds.');
    } catch (e) {
      this.notify.error(e, 'Could not send a test notification.');
    } finally {
      this.busy.set(false);
    }
  }

  async disable(): Promise<void> {
    this.busy.set(true);
    try {
      await this.service.disablePush();
    } catch (e) {
      this.notify.error(e);
    } finally {
      this.busy.set(false);
    }
  }

  async unmute(channelId: string): Promise<void> {
    this.chat.setMutedLocally(channelId, false);
    try {
      await this.chatData.setMuted(channelId, false);
    } catch (e) {
      this.chat.setMutedLocally(channelId, true);
      this.notify.error(e);
    }
  }
}
