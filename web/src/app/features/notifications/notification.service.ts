import { Injectable, effect, inject, signal } from '@angular/core';
import { SwPush } from '@angular/service-worker';
import { Router } from '@angular/router';
import { Subscription, debounceTime, firstValueFrom } from 'rxjs';
import { AuthService } from '../../core/auth.service';
import { ClubService } from '../../core/club.service';
import { environment } from '../../../environments/environment';
import { NotificationsData } from './notifications.data';

export type PushState = 'unsupported' | 'not-configured' | 'denied' | 'off' | 'on';

/** Unread notification count (live) and this device's push subscription. */
@Injectable({ providedIn: 'root' })
export class NotificationService {
  private readonly data = inject(NotificationsData);
  private readonly auth = inject(AuthService);
  private readonly club = inject(ClubService);
  private readonly swPush = inject(SwPush);
  private readonly router = inject(Router);

  readonly unread = signal(0);
  /** Bumped on every server-side change, so open lists can reload. */
  readonly version = signal(0);
  readonly pushState = signal<PushState>('off');

  private sub: Subscription | null = null;

  constructor() {
    effect((onCleanup) => {
      const userId = this.club.hasAccess() ? (this.auth.user()?.id ?? null) : null;
      this.sub?.unsubscribe();
      this.unread.set(0);
      if (!userId) return;
      this.sub = this.data
        .changes(userId)
        .pipe(debounceTime(300))
        .subscribe(() => {
          this.version.update((v) => v + 1);
          void this.refreshCount();
        });
      const onVisible = () => document.visibilityState === 'visible' && void this.refreshCount();
      document.addEventListener('visibilitychange', onVisible);
      onCleanup(() => {
        this.sub?.unsubscribe();
        document.removeEventListener('visibilitychange', onVisible);
      });
    });

    void this.refreshPushState();
    // Clicks are handled by the service worker (onActionClick); this covers older workers.
    this.swPush.notificationClicks.subscribe(({ notification }) => {
      const url = (notification.data as { url?: string } | undefined)?.url;
      if (url?.startsWith('/')) void this.router.navigateByUrl(url);
    });
    // The browser may rotate the subscription; keep the server copy fresh.
    this.swPush.subscription.subscribe((sub) => {
      if (sub && this.auth.user()) void this.data.saveSubscription(sub.toJSON()).catch(() => {});
    });
  }

  async refreshCount(): Promise<void> {
    try {
      this.unread.set(await this.data.unreadCount());
    } catch (e) {
      console.warn('Unread count failed', e);
    }
  }

  async refreshPushState(): Promise<void> {
    if (!this.swPush.isEnabled || !('Notification' in window)) {
      this.pushState.set('unsupported');
      return;
    }
    if (!environment.vapidPublicKey) {
      this.pushState.set('not-configured');
      return;
    }
    if (Notification.permission === 'denied') {
      this.pushState.set('denied');
      return;
    }
    const sub = await firstValueFrom(this.swPush.subscription);
    this.pushState.set(sub ? 'on' : 'off');
  }

  /** Asks for permission, subscribes this device and stores it server-side. */
  async enablePush(): Promise<void> {
    const sub = await this.swPush.requestSubscription({
      serverPublicKey: environment.vapidPublicKey,
    });
    await this.data.saveSubscription(sub.toJSON());
    await this.refreshPushState();
  }

  async disablePush(): Promise<void> {
    const sub = await firstValueFrom(this.swPush.subscription);
    if (sub) {
      await this.data.deleteSubscription(sub.endpoint).catch(() => {});
      await this.swPush.unsubscribe();
    }
    await this.refreshPushState();
  }

  /** Call before signing out: this device should stop receiving this user's pushes. */
  async forgetDevice(): Promise<void> {
    if (!this.swPush.isEnabled) return;
    try {
      const sub = await firstValueFrom(this.swPush.subscription);
      if (sub) await this.data.deleteSubscription(sub.endpoint);
    } catch {
      // Signing out must not fail because of this.
    }
  }
}
