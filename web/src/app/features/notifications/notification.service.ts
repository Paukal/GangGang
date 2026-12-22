import { DestroyRef, Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { isIos, isStandalone } from '../../core/install.service';
import { MatDialog } from '@angular/material/dialog';
import { SwPush } from '@angular/service-worker';
import { Router } from '@angular/router';
import { Subscription, TimeoutError, debounceTime, firstValueFrom, from, timeout } from 'rxjs';
import { AuthService } from '../../core/auth.service';
import { ClubService } from '../../core/club.service';
import { environment } from '../../../environments/environment';
import { NotificationsData } from './notifications.data';
import {
  activePushSession,
  closeOtherNotifications,
  closeOtherPreviews,
  markPushEndpointRetired,
  previewPreference,
  pushPaused,
  retiredPushEndpoints,
} from '../../core/preview-settings';
import {
  LatePushDialog,
  type LatePushData,
  latePushSnoozed,
  phoneKind,
  shouldOfferLatePushHelp,
} from './late-push.dialog';
import { PushPromptDialog, type PushPromptKind } from './push-prompt.dialog';

export type PushState = 'unsupported' | 'not-configured' | 'denied' | 'off' | 'on' | 'degraded';

/** Unread notification count (live) and this device's push subscription. */
@Injectable({ providedIn: 'root' })
export class NotificationService {
  private readonly data = inject(NotificationsData);
  private readonly auth = inject(AuthService);
  private readonly club = inject(ClubService);
  private readonly swPush = inject(SwPush);
  private readonly router = inject(Router);
  private readonly dialog = inject(MatDialog);

  private readonly unreadState = signal({ generation: this.auth.generation(), count: 0 });
  readonly unread = computed(() => {
    const state = this.unreadState();
    return state.generation === this.auth.generation() && this.club.hasAccess() ? state.count : 0;
  });
  /** Bumped on every server-side change, so open lists can reload. */
  readonly version = signal(0);
  readonly pushState = signal<PushState>('off');
  readonly previews = signal<boolean | null>(null);

  private sub: Subscription | null = null;
  /** The pop-up shows at most once per app open. */
  private prompted = false;
  private pushRevision = 0;

  constructor() {
    effect(() => {
      const user = this.auth.user()?.id;
      const generation = this.auth.generation();
      this.previews.set(null);
      if (user)
        void previewPreference(user)
          .then((enabled) => {
            if (generation === this.auth.generation()) this.previews.set(enabled);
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
      const generation = this.auth.generation();
      this.sub?.unsubscribe();
      this.clearUnread();
      if (!userId) return;
      this.sub = this.data
        .changes(userId)
        .pipe(debounceTime(300))
        .subscribe(() => {
          if (generation !== this.auth.generation()) return;
          this.version.update((v) => v + 1);
          void this.refreshCount();
        });
      const onVisible = () =>
        generation === this.auth.generation() &&
        document.visibilityState === 'visible' &&
        void this.refreshCount();
      document.addEventListener('visibilitychange', onVisible);
      onCleanup(() => {
        this.sub?.unsubscribe();
        document.removeEventListener('visibilitychange', onVisible);
      });
    });

    void this.refreshPushState();
    // Clicks are handled by the service worker (onActionClick); this covers older workers.
    this.swPush.notificationClicks.subscribe(({ notification }) => {
      const data = notification.data as
        { url?: string; pushOwner?: string; pushSession?: string } | undefined;
      const owner = this.auth.user()?.id;
      const generation = this.auth.generation();
      if (!owner || data?.pushOwner !== owner || !data.pushSession || !data.url?.startsWith('/'))
        return;
      const { url, pushSession } = data;
      void activePushSession(owner).then((session) => {
        if (session === pushSession && generation === this.auth.generation())
          void this.router.navigateByUrl(url);
      });
    });
    // Every app open (and sign-in): make sure this phone is still subscribed and the server
    // has it. iPhones sometimes drop subscriptions silently.
    effect(() => {
      this.auth.generation();
      const signedIn = this.club.hasAccess() && !!this.auth.user();
      if (signedIn) untracked(() => void this.syncDevice());
    });
    const onVisible = () => {
      if (document.visibilityState === 'visible' && this.club.hasAccess())
        void this.refreshPushState();
    };
    document.addEventListener('visibilitychange', onVisible);
    inject(DestroyRef).onDestroy(() => document.removeEventListener('visibilitychange', onVisible));
  }

  /**
   * Notifications allowed but this phone has no subscription (or one for an old key):
   * subscribe again without asking. Otherwise re-send it so the server copy is fresh.
   */
  async syncDevice(): Promise<void> {
    if (
      !this.swPush.isEnabled ||
      !environment.vapidPublicKey ||
      !('Notification' in window) ||
      Notification.permission !== 'granted'
    ) {
      await this.refreshPushState();
      return;
    }
    const user = this.auth.user()?.id;
    const generation = this.auth.generation();
    const revision = this.pushRevision;
    const current = () => generation === this.auth.generation() && revision === this.pushRevision;
    try {
      if (!user || (await pushPaused(user))) {
        if (current()) this.pushState.set('off');
        return;
      }
      if (!current()) return;
      let sub = await this.browserSubscription();
      const retired: string[] = await retiredPushEndpoints(user).catch(() => []);
      if (!current()) return;
      if (sub && retired.includes(sub.endpoint)) {
        await this.unsubscribeBrowser(sub);
        sub = null;
      }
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
      if (!current()) return;
      // Only remove dormant endpoints. A browser can reuse an endpoint when resubscribing.
      await Promise.all(
        retired.map(async (endpoint) => {
          try {
            if (!current()) return;
            if (endpoint !== sub.endpoint) await this.deleteRetired(user, endpoint);
            await markPushEndpointRetired(user, endpoint, false);
          } catch {
            // A later sign-in can retry a failed deletion.
          }
        }),
      );
    } catch (e) {
      console.warn('Could not refresh push subscription', e);
      if (e instanceof TimeoutError) {
        if (current()) this.pushState.set('degraded');
        return;
      }
    }
    if (current()) await this.refreshPushState();
  }

  /** On app open: if notifications aren't on, ask (or explain how) in a pop-up. */
  async promptOnOpen(): Promise<void> {
    const user = this.auth.user()?.id;
    const generation = this.auth.generation();
    if (this.prompted || !user || !this.club.hasAccess()) return;
    this.prompted = true;
    await this.syncDevice();
    if (generation !== this.auth.generation()) return;
    await this.refreshPushState();
    if (
      generation !== this.auth.generation() ||
      (await pushPaused(user).catch(() => false)) ||
      generation !== this.auth.generation()
    )
      return;
    const kind = this.promptKind();
    if (!kind) {
      void this.offerLatePushHelp(generation);
      return;
    }
    this.dialog.open<PushPromptDialog, PushPromptKind>(PushPromptDialog, {
      data: kind,
      maxWidth: '420px',
      autoFocus: 'dialog',
    });
  }

  /** Notifications on but arriving late on this phone: show how to stop it holding them back. */
  private async offerLatePushHelp(generation: number): Promise<void> {
    const current = () =>
      this.auth.generation() === generation && this.club.hasAccess() && this.pushState() === 'on';
    if (!current() || latePushSnoozed()) return;
    try {
      if (!(await phoneKind()) || !current()) return;
      const status = await this.data.pushDelayStatus();
      if (!current() || !shouldOfferLatePushHelp(status) || latePushSnoozed()) return;
      this.dialog.open<LatePushDialog, LatePushData>(LatePushDialog, {
        data: { lateMinutes: status.typical_late_minutes, auto: true },
        maxWidth: '460px',
        autoFocus: 'dialog',
      });
    } catch (e) {
      console.warn('Late notification check failed', e);
    }
  }

  private promptKind(): PushPromptKind | null {
    switch (this.pushState()) {
      case 'off':
        return 'ask';
      case 'denied':
        return 'blocked';
      case 'degraded':
        return 'degraded';
      case 'unsupported':
        // iPhone/iPad in Safari: push needs the Home Screen app.
        return isIos() && !isStandalone() ? 'install' : null;
      default:
        return null;
    }
  }

  async refreshCount(): Promise<void> {
    const user = this.auth.user()?.id;
    const generation = this.auth.generation();
    if (!user || !this.club.hasAccess()) return;
    try {
      const count = await this.data.unreadCount(user);
      if (generation === this.auth.generation() && this.club.hasAccess())
        this.unreadState.set({ generation, count });
    } catch (e) {
      if (generation === this.auth.generation()) console.warn('Unread count failed', e);
    }
  }

  clearUnread(): void {
    this.unreadState.set({ generation: this.auth.generation(), count: 0 });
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
    const generation = this.auth.generation();
    const revision = this.pushRevision;
    const current = () => generation === this.auth.generation() && revision === this.pushRevision;
    try {
      const paused = user ? await pushPaused(user).catch(() => null) : false;
      if (!current()) return;
      if (!user || paused) {
        this.pushState.set('off');
        return;
      }
      const sub = await this.browserSubscription();
      if (!current()) return;
      const ready = !!sub && paused === false && (await this.auth.ensurePushSession());
      if (current()) this.pushState.set(!sub ? 'off' : ready ? 'on' : 'degraded');
    } catch {
      if (current()) this.pushState.set('degraded');
    }
  }

  /** Asks for permission, subscribes this device and stores it server-side. */
  async enablePush(): Promise<void> {
    const user = this.auth.user()?.id;
    if (!user) return;
    const generation = this.auth.generation();
    const revision = ++this.pushRevision;
    // Keep requestSubscription on the original user gesture for iOS.
    const sub = await this.swPush.requestSubscription({
      serverPublicKey: environment.vapidPublicKey,
    });
    const current = () => generation === this.auth.generation() && revision === this.pushRevision;
    if (!current()) return;
    await this.data.saveSubscription(sub.toJSON());
    if (current()) {
      await pushPaused(user, false);
      if (!current()) return;
      await this.refreshPushState();
      if (current() && this.pushState() === 'degraded')
        throw new Error(
          'Push needs attention. Reload GangGang or allow site storage, then try again.',
        );
    }
  }

  async setPreviews(value: boolean): Promise<void> {
    const user = this.auth.user()?.id;
    if (!user || this.previews() === null) return;
    const generation = this.auth.generation();
    const enabled = await previewPreference(user, value);
    if (generation !== this.auth.generation()) return;
    this.previews.set(enabled);
    if (!enabled) await closeOtherPreviews();
  }

  async disablePush(): Promise<void> {
    const user = this.auth.user()?.id;
    const generation = this.auth.generation();
    const revision = ++this.pushRevision;
    const current = () => generation === this.auth.generation() && revision === this.pushRevision;
    // A storage error must not prevent unsubscribing.
    const saved = user && (await pushPaused(user, true).catch(() => false));
    if (!current()) return;
    await closeOtherNotifications();
    if (!current()) return;
    const sub = await this.browserSubscription().catch(() => undefined);
    if (!current()) return;
    if (sub === undefined) {
      this.pushState.set(saved ? 'off' : 'degraded');
      throw new Error(
        saved
          ? 'Push is paused, but the browser subscription could not be removed.'
          : 'Could not turn off push notifications. Try again or block them in your browser settings.',
      );
    }
    if (sub) {
      await this.data.deleteSubscription(sub.endpoint).catch(() => {});
      if (!current()) return;
      await this.swPush.unsubscribe();
    }
    await this.refreshPushState();
    if (user && !saved)
      throw new Error(
        'Push is off for now. This device could not save your choice, so notifications may resume when you reopen the app.',
      );
  }

  /** Call before signing out: suppress all pushes even if both cleanup calls fail. */
  async forgetDevice(): Promise<boolean> {
    const user = this.auth.user()?.id;
    const generation = this.auth.generation();
    const revision = ++this.pushRevision;
    const current = () => generation === this.auth.generation() && revision === this.pushRevision;
    const cleared = await this.auth.stopPushForCurrentSession();
    if (!user || !current()) return true;
    if (!this.swPush.isEnabled) return cleared;
    try {
      // A browser may advertise workers without ever registering one.
      const sub = await firstValueFrom(this.swPush.subscription.pipe(timeout(2000)));
      if (!sub || !current()) return true;
      await markPushEndpointRetired(user, sub.endpoint).catch(() => {});
      if (!current()) return true;
      const [unsubscribed] = await Promise.allSettled([
        this.unsubscribeBrowser(sub),
        this.deleteRetired(user, sub.endpoint).then(() =>
          markPushEndpointRetired(user, sub.endpoint, false),
        ),
      ]);
      // Server removal cannot retract push deliveries already queued.
      return cleared || unsubscribed.status === 'fulfilled';
    } catch {
      return cleared;
    }
  }

  private async deleteRetired(user: string, endpoint: string) {
    const session = this.auth.session();
    if (!session?.access_token || session.user.id !== user) throw new Error('Push account changed');
    await this.data.deleteSubscription(
      endpoint,
      AbortSignal.timeout(3000),
      `Bearer ${session.access_token}`,
    );
  }

  private async unsubscribeBrowser(sub: PushSubscription) {
    const removed = await firstValueFrom(from(sub.unsubscribe()).pipe(timeout(2000)));
    if (!removed) throw new Error('Could not unsubscribe this browser');
  }

  private browserSubscription() {
    return firstValueFrom(this.swPush.subscription.pipe(timeout(5000)));
  }
}

/** Does the subscription use this VAPID public key (base64url)? */
function sameKey(key: ArrayBuffer | null, base64url: string): boolean {
  if (!key) return true;
  const raw = atob(base64url.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(key);
  if (bytes.length !== raw.length) return false;
  return bytes.every((b, i) => b === raw.charCodeAt(i));
}
