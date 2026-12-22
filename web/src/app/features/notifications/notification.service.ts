import { DestroyRef, Injectable, effect, inject, signal, untracked } from '@angular/core';
import { isIos, isStandalone } from '../../core/install.service';
import { MatDialog } from '@angular/material/dialog';
import { SwPush } from '@angular/service-worker';
import { Router } from '@angular/router';
import { Subscription, debounceTime, firstValueFrom, timeout } from 'rxjs';
import { AuthService } from '../../core/auth.service';
import { ClubService } from '../../core/club.service';
import { environment } from '../../../environments/environment';
import { NotificationsData } from './notifications.data';
import { closeOtherPreviews, previewPreference, pushPaused } from '../../core/preview-settings';
import { PushPromptDialog, type PushPromptKind } from './push-prompt.dialog';

export type PushState = 'unsupported' | 'not-configured' | 'denied' | 'off' | 'on';

/** Unread notification count (live) and this device's push subscription. */
@Injectable({ providedIn: 'root' })
export class NotificationService {
  private readonly data = inject(NotificationsData);
  private readonly auth = inject(AuthService);
  private readonly club = inject(ClubService);
  private readonly swPush = inject(SwPush);
  private readonly router = inject(Router);
  private readonly dialog = inject(MatDialog);

  readonly unread = signal(0);
  /** Bumped on every server-side change, so open lists can reload. */
  readonly version = signal(0);
  readonly pushState = signal<PushState>('off');
  readonly previews = signal<boolean | null>(null);

  private sub: Subscription | null = null;
  /** The pop-up shows at most once per app open. */
  private prompted = false;
  private pushRevision = 0;

  constructor() {
    effect((onCleanup) => {
      const user = this.auth.user()?.id;
      let active = true;
      onCleanup(() => {
        active = false;
      });
      this.previews.set(null);
      if (user)
        void previewPreference(user)
          .then((enabled) => {
            if (active) this.previews.set(enabled);
          })
          .catch(() => {});
    });
    // Forget and rotation invalidate previews that are already displayed.
    if (typeof BroadcastChannel !== 'undefined') {
      const changes = new BroadcastChannel('gg-chat-keys');
      changes.onmessage = ({ data }) => {
        if (data === 'changed') void closeOtherPreviews();
      };
      inject(DestroyRef).onDestroy(() => changes.close());
    }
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
    // Every app open (and sign-in): make sure this phone is still subscribed and the server
    // has it. iPhones sometimes drop subscriptions silently.
    effect(() => {
      const signedIn = this.club.hasAccess() && !!this.auth.user();
      if (signedIn) untracked(() => void this.syncDevice());
    });
  }

  /**
   * Notifications allowed but this phone has no subscription (or one for an old key):
   * subscribe again without asking. Otherwise re-send it so the server copy is fresh.
   */
  async syncDevice(): Promise<void> {
    if (!this.swPush.isEnabled || !environment.vapidPublicKey) return;
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const user = this.auth.user()?.id;
    const revision = this.pushRevision;
    const current = () => user === this.auth.user()?.id && revision === this.pushRevision;
    try {
      if (!user || (await pushPaused(user)) || !current()) return;
      let sub = await firstValueFrom(this.swPush.subscription);
      if (!current()) return;
      if (sub && !sameKey(sub.options.applicationServerKey, environment.vapidPublicKey)) {
        await sub.unsubscribe();
        sub = null;
      }
      if (!current()) return;
      sub ??= await this.swPush.requestSubscription({
        serverPublicKey: environment.vapidPublicKey,
      });
      if ((await pushPaused(user)) || !current()) return;
      await this.data.saveSubscription(sub.toJSON());
    } catch (e) {
      console.warn('Could not refresh push subscription', e);
    }
    await this.refreshPushState();
  }

  /** On app open: if notifications aren't on, ask (or explain how) in a pop-up. */
  async promptOnOpen(): Promise<void> {
    if (this.prompted) return;
    this.prompted = true;
    // Wait for the signed-in member, then for the silent re-subscribe to finish.
    await waitFor(() => this.club.hasAccess() && !!this.auth.user());
    await this.syncDevice();
    await this.refreshPushState();
    const user = this.auth.user()?.id;
    if (!user || (await pushPaused(user).catch(() => false)) || user !== this.auth.user()?.id)
      return;
    const kind = this.promptKind();
    if (!kind) return;
    this.dialog.open<PushPromptDialog, PushPromptKind>(PushPromptDialog, {
      data: kind,
      maxWidth: '420px',
      autoFocus: 'dialog',
    });
  }

  private promptKind(): PushPromptKind | null {
    switch (this.pushState()) {
      case 'off':
        return 'ask';
      case 'denied':
        return 'blocked';
      case 'unsupported':
        // iPhone/iPad in Safari: push needs the Home Screen app.
        return isIos() && !isStandalone() ? 'install' : null;
      default:
        return null;
    }
  }

  async refreshCount(): Promise<void> {
    try {
      this.unread.set(await this.data.unreadCount());
    } catch (e) {
      console.warn('Unread count failed', e);
    }
  }

  async refreshPushState(): Promise<void> {
    if (!this.swPush.isEnabled && isIos() && !isStandalone()) {
      this.pushState.set('unsupported');
      return;
    }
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
    const user = this.auth.user()?.id;
    const sub = await firstValueFrom(this.swPush.subscription);
    const paused = user && (await pushPaused(user).catch(() => false));
    if (user === this.auth.user()?.id) this.pushState.set(sub && !paused ? 'on' : 'off');
  }

  /** Asks for permission, subscribes this device and stores it server-side. */
  async enablePush(): Promise<void> {
    const user = this.auth.user()?.id;
    if (!user) return;
    const revision = ++this.pushRevision;
    // Keep requestSubscription on the original user gesture for iOS.
    const sub = await this.swPush.requestSubscription({
      serverPublicKey: environment.vapidPublicKey,
    });
    if (user !== this.auth.user()?.id || revision !== this.pushRevision) return;
    await this.data.saveSubscription(sub.toJSON());
    if (revision === this.pushRevision && user === this.auth.user()?.id)
      await pushPaused(user, false);
    await this.refreshPushState();
  }

  async setPreviews(value: boolean): Promise<void> {
    const user = this.auth.user()?.id;
    if (!user || this.previews() === null) return;
    const enabled = await previewPreference(user, value);
    if (user !== this.auth.user()?.id) return;
    this.previews.set(enabled);
    if (!enabled) await closeOtherPreviews();
  }

  async disablePush(): Promise<void> {
    const user = this.auth.user()?.id;
    const revision = ++this.pushRevision;
    // A storage error must not prevent unsubscribing.
    const saved = user && (await pushPaused(user, true).catch(() => false));
    await closeOtherPreviews();
    if (user !== this.auth.user()?.id || revision !== this.pushRevision) return;
    const sub = await firstValueFrom(this.swPush.subscription);
    if (user !== this.auth.user()?.id || revision !== this.pushRevision) return;
    if (sub) {
      await this.data.deleteSubscription(sub.endpoint).catch(() => {});
      await this.swPush.unsubscribe();
    }
    await this.refreshPushState();
    if (user && !saved)
      throw new Error(
        'Push is off for now. This device could not save your choice, so notifications may resume when you reopen the app.',
      );
  }

  /** Call before signing out: this device should stop receiving this user's pushes. */
  async forgetDevice(): Promise<void> {
    if (!this.swPush.isEnabled) return;
    try {
      // A browser may advertise workers without ever registering one.
      // Sign-out still needs to finish in that case.
      const user = this.auth.user()?.id;
      const sub = await firstValueFrom(this.swPush.subscription.pipe(timeout(2000)));
      if (sub && user && this.auth.user()?.id === user)
        await this.data.deleteSubscription(sub.endpoint, AbortSignal.timeout(3000));
    } catch {
      // Signing out must not fail because of this.
    }
  }
}

/** Resolves once `ready()` is true (checked every 200 ms). */
function waitFor(ready: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const check = () => (ready() ? resolve() : setTimeout(check, 200));
    check();
  });
}

/** Does the subscription use this VAPID public key (base64url)? */
function sameKey(key: ArrayBuffer | null, base64url: string): boolean {
  if (!key) return true;
  const raw = atob(base64url.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(key);
  if (bytes.length !== raw.length) return false;
  return bytes.every((b, i) => b === raw.charCodeAt(i));
}
