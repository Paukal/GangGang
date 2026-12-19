import { Logo } from '../../shared/ui/logo';
import { ChangeDetectionStrategy, Component, computed, effect, inject } from '@angular/core';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CallService } from '../../features/calls/call.service';
import { CallScreen } from '../../features/calls/call-screen';
import { IncomingCall } from '../../features/calls/incoming-call';
import { MatIconModule } from '@angular/material/icon';
import { MatButtonModule } from '@angular/material/button';
import { MatToolbarModule } from '@angular/material/toolbar';
import { PresenceService } from '../presence.service';
import { LiveLocationService } from '../../features/chat/live-location.service';
import { ClubEmojiService } from '../../features/emoji/club-emoji.service';
import { ClubService, displayName } from '../club.service';
import { ThemeService } from '../theme.service';
import { Avatar } from '../../shared/ui/avatar';
import { ChatService } from '../../features/chat/chat.service';
import { NotificationService } from '../../features/notifications/notification.service';
import { VersionService } from '../version.service';

type BadgeNavigator = Navigator & {
  setAppBadge?: (n?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
};

function setAppBadge(count: number): void {
  const nav = navigator as BadgeNavigator;
  if (!nav.setAppBadge || !nav.clearAppBadge) return;
  void (count > 0 ? nav.setAppBadge(count) : nav.clearAppBadge()).catch(() => {});
}

interface NavItem {
  path: string;
  label: string;
  icon: string;
  exact?: boolean;
  badge?: 'chat';
}

@Component({
  selector: 'app-shell',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    Logo,
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    MatIconModule,
    MatButtonModule,
    MatToolbarModule,
    Avatar,
    CallScreen,
    IncomingCall,
  ],
  templateUrl: './shell.html',
  styleUrl: './shell.scss',
})
export class Shell {
  private readonly clubService = inject(ClubService);
  private readonly theme = inject(ThemeService);
  protected readonly chat = inject(ChatService);
  protected readonly notifications = inject(NotificationService);

  protected readonly clubName = computed(() => this.clubService.club()?.name ?? 'GangGang');
  protected readonly profile = this.clubService.profile;
  protected readonly userName = computed(() => displayName(this.profile()));

  protected readonly nav: NavItem[] = [
    { path: '/', label: 'Home', icon: 'home', exact: true },
    { path: '/availability', label: 'Availability', icon: 'event_available' },
    { path: '/events', label: 'Events', icon: 'celebration' },
    { path: '/chat', label: 'Chat', icon: 'chat_bubble', badge: 'chat' },
    { path: '/profile', label: 'Profile', icon: 'person' },
  ];

  constructor() {
    // Starts online status for the signed-in member.
    inject(PresenceService);
    // A live location share still running (from before the app closed) keeps moving.
    const live = inject(LiveLocationService);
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
      if (!(e instanceof NavigationEnd)) return;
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
    void inject(VersionService)
      .whatsNewOnOpen()
      .finally(() => void this.notifications.promptOnOpen());
  }
}
