import { DeliveryService } from '../../features/chat/delivery.service';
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
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CallService } from '../../features/calls/call.service';
import { CallScreen } from '../../features/calls/call-screen';
import { IncomingCall } from '../../features/calls/incoming-call';
import { MatIconModule } from '@angular/material/icon';
import { MatButtonModule } from '@angular/material/button';
import { PresenceService } from '../presence.service';
import { AuthService } from '../auth.service';
import type { ChatKeysData } from '../../features/chat/chat-keys.dialog';
import { SealedChatService } from '../../features/chat/sealed-chat.service';
import { LiveLocationService } from '../../features/chat/live-location.service';
import { ClubEmojiService } from '../../features/emoji/club-emoji.service';
import { ClubService, shortName } from '../club.service';
import { MatDialog } from '@angular/material/dialog';
import { MatBottomSheet } from '@angular/material/bottom-sheet';
import { MatSnackBar } from '@angular/material/snack-bar';
import { firstValueFrom } from 'rxjs';
import { ThemeService } from '../theme.service';
import { ChatService } from '../../features/chat/chat.service';
import { NotificationService } from '../../features/notifications/notification.service';
import { VersionService } from '../version.service';
import { ChatBubble } from './chat-bubble';
import { TabSwipe } from './tab-swipe';
import { PullToRefresh } from './pull-to-refresh';
import { OutService } from '../../features/out/out.service';
import { InstallService } from '../install.service';

type BadgeNavigator = Navigator & {
  setAppBadge?: (n?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
};

function setAppBadge(count: number): void {
  const nav = navigator as BadgeNavigator;
  if (!nav.setAppBadge || !nav.clearAppBadge) return;
  void (count > 0 ? nav.setAppBadge(count) : nav.clearAppBadge()).catch(() => {});
}

const WELCOME_KEY = 'gg-welcome-seen';

interface NavItem {
  path: string;
  label: string;
  icon: string;
  exact?: boolean;
  badge?: 'chat' | 'notifications';
}

@Component({
  selector: 'app-shell',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    MatIconModule,
    MatButtonModule,
    CallScreen,
    IncomingCall,
    PullToRefresh,
    ChatBubble,
    TabSwipe,
  ],
  templateUrl: './shell.html',
  styleUrl: './shell.scss',
})
export class Shell {
  private readonly clubService = inject(ClubService);
  private readonly auth = inject(AuthService);
  private readonly generation = this.auth.generation();
  protected readonly accountIsCurrent = () =>
    this.auth.isAuthenticated() && this.auth.generation() === this.generation;
  private readonly secure = inject(SealedChatService);
  private readonly member = computed(() => {
    const user = this.auth.user()?.id;
    return this.accountIsCurrent() &&
      user &&
      this.clubService.hasAccess() &&
      this.clubService.membership()?.user_id === user
      ? user
      : null;
  });
  private readonly reminderFor = signal<string | null>(null);
  protected readonly recoveryAvailable = computed(
    () => !!this.member() && this.reminderFor() === this.member(),
  );
  protected async saveRecovery() {
    const user = this.member();
    if (!user || !this.recoveryAvailable()) return;
    const { ChatKeysDialog } = await import('../../features/chat/chat-keys.dialog');
    const active = () => user === this.member() && this.recoveryAvailable();
    if (!active()) return;
    this.dialog.open<InstanceType<typeof ChatKeysDialog>, ChatKeysData>(ChatKeysDialog, {
      data: { user, active, channel: null },
      autoFocus: 'dialog',
      width: '440px',
      maxWidth: '95vw',
    });
  }
  private readonly theme = inject(ThemeService);
  protected readonly chat = inject(ChatService);
  protected readonly notifications = inject(NotificationService);

  protected readonly profile = this.clubService.profile;

  protected readonly nav: NavItem[] = [
    { path: '/', label: 'Home', icon: 'home', exact: true },
    { path: '/availability', label: 'Availability', icon: 'event_available' },
    { path: '/events', label: 'Events', icon: 'celebration' },
    { path: '/chat', label: 'Chat', icon: 'chat_bubble', badge: 'chat' },
    { path: '/profile', label: 'Profile', icon: 'person', badge: 'notifications' },
  ];

  /** Swipe left/right on these pages to move between them. */
  protected readonly tabPaths = this.nav.map((n) => n.path);

  /** Unread counter on a tab: chat messages on Chat, notifications on Profile. */
  protected badgeCount(item: NavItem): number {
    if (item.badge === 'chat') return this.chat.unreadTotal();
    if (item.badge === 'notifications') return this.notifications.unread();
    return 0;
  }

  /** Bumped by pull-to-refresh to re-create the page. */
  protected readonly pageKey = signal(0);
  /** In a chat (it scrolls by itself and loads older messages at the top): no pull-to-refresh. */
  protected readonly inChat = signal(false);

  protected refreshPage(): void {
    this.pageKey.update((k) => k + 1);
    void this.chat.refresh();
    void this.notifications.refreshCount();
    void this.out.load();
  }

  private readonly dialog = inject(MatDialog);
  private readonly out = inject(OutService);

  /** Once per phone, for members who joined in the last 2 weeks. Resolves true if shown. */
  private async welcomeIfNew(): Promise<boolean> {
    if (localStorage.getItem(WELCOME_KEY)) return false;
    for (let i = 0; i < 40 && this.accountIsCurrent() && !this.clubService.membership(); i++)
      await new Promise((r) => setTimeout(r, 250));
    if (!this.accountIsCurrent()) return false;
    const since = this.clubService.membership()?.member_since;
    if (!since || Date.now() - Date.parse(since) > 14 * 86_400_000) return false;
    await this.notifications.refreshPushState().catch(() => undefined);
    const { WelcomeDialog } = await import('../../shared/ui/welcome.dialog');
    if (!this.accountIsCurrent()) return false;
    localStorage.setItem(WELCOME_KEY, '1');
    const ref = this.dialog.open(WelcomeDialog, {
      data: { firstName: shortName(this.profile()) },
      maxWidth: '420px',
      autoFocus: 'dialog',
    });
    await firstValueFrom(ref.afterClosed());
    return true;
  }

  constructor() {
    const sheet = inject(MatBottomSheet);
    const snackbar = inject(MatSnackBar);
    const dismissOnAccountChange = () => {
      if (this.accountIsCurrent()) return;
      this.dialog.closeAll();
      sheet.dismiss();
      snackbar.dismiss();
    };
    effect(() => {
      if (!this.accountIsCurrent()) untracked(dismissOnAccountChange);
    });
    inject(DestroyRef).onDestroy(dismissOnAccountChange);
    // Starts online status for the signed-in member.
    inject(PresenceService);
    // Keeps the browser's install offer for Home's "Install GangGang" button.
    inject(InstallService);
    // A live location share still running (from before the app closed) keeps moving.
    const live = inject(LiveLocationService);
    // Enroll on sign-in, even before a member opens a conversation. A fresh
    // device for a registered account must still use its recovery code.
    effect((onCleanup) => {
      const user = this.member();
      if (!user) return;
      const enroll = () => {
        if (this.member() === user)
          void this.secure.ensureChatKey(user).catch(() => {
            /* Retry on reconnect or when opening chat. */
          });
      };
      untracked(enroll);
      window.addEventListener('online', enroll);
      onCleanup(() => window.removeEventListener('online', enroll));
    });
    effect((onCleanup) => {
      const user = this.member();
      this.secure.revision();
      this.secure.recoveryRevision();
      this.reminderFor.set(null);
      if (!user) return;
      let active = true;
      onCleanup(() => {
        active = false;
      });
      void this.secure
        .localRecoveryPrint(user)
        .then((print) => {
          if (active && print && this.member() === user) this.reminderFor.set(user);
        })
        .catch(() => {});
    });
    const delivery = inject(DeliveryService);
    effect((onCleanup) => {
      const user = this.member();
      this.secure.revision();
      if (!user) return;
      const refresh = () => {
        if (this.member() === user && document.visibilityState === 'visible')
          void delivery.maintain(user).catch(() => {
            /* The composer retries before sending. */
          });
      };
      untracked(refresh);
      const interval = setInterval(refresh, 60000);
      window.addEventListener('online', refresh);
      document.addEventListener('visibilitychange', refresh);
      onCleanup(() => {
        clearInterval(interval);
        window.removeEventListener('online', refresh);
        document.removeEventListener('visibilitychange', refresh);
      });
    });
    // Club emoji show in messages, reactions and photo reactions everywhere.
    const clubEmoji = inject(ClubEmojiService);
    effect(() => {
      const clubId = this.clubService.clubId();
      if (clubId) void clubEmoji.load(clubId).catch(() => undefined);
    });
    effect(() => {
      const id = this.profile()?.id;
      if (id) void live.resume(id);
    });
    // Calls: ring when someone calls me; open a call from a notification link (?call=).
    const calls = inject(CallService);
    effect(() => {
      const clubId = this.clubService.clubId();
      if (clubId) void calls.watch(clubId);
    });
    const router = inject(Router);
    router.events.pipe(takeUntilDestroyed()).subscribe((e) => {
      if (!(e instanceof NavigationEnd) || !this.accountIsCurrent()) return;
      this.inChat.set(/^\/chat\/(?!members\/)[^/?#]+/.test(e.urlAfterRedirects));
      const tree = router.parseUrl(e.urlAfterRedirects);
      const callId = tree.queryParams['call'];
      if (typeof callId !== 'string') return;
      delete tree.queryParams['call'];
      void router.navigateByUrl(tree, { replaceUrl: true });
      void calls.openFromLink(callId);
    });
    // The profile's stored theme wins over the device-local default.
    effect(() => this.theme.set(this.profile()?.theme));
    // Number on the app icon: unread notifications + unread chat messages (pushes set it
    // while the app is closed; this keeps it right while it's open).
    effect(() => setAppBadge(this.notifications.unread() + this.chat.unreadTotal()));
    // After an update: "What's new" once; then ask for notifications (every open until on).
    // A new member gets the welcome instead (it ends with turning notifications on).
    void inject(VersionService)
      .whatsNewOnOpen(this.accountIsCurrent)
      .finally(async () => {
        if (this.accountIsCurrent() && !(await this.welcomeIfNew()) && this.accountIsCurrent())
          void this.notifications.promptOnOpen();
      });
  }
}
