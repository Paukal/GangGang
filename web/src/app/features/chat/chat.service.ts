import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { Subscription, debounceTime } from 'rxjs';
import { ClubService } from '../../core/club.service';
import { ChatData, type ChannelOverview } from './chat.data';

/**
 * Club-wide chat state: channel list with unread counts, kept live while the app
 * is open. Used by the chat list and the navigation badge.
 */
@Injectable({ providedIn: 'root' })
export class ChatService {
  private readonly data = inject(ChatData);
  private readonly club = inject(ClubService);

  readonly channels = signal<ChannelOverview[] | null>(null);
  readonly error = signal(false);
  /** Channel the user is looking at: its new messages don't count as unread. */
  readonly openChannelId = signal<string | null>(null);
  readonly unreadTotal = computed(() =>
    (this.channels() ?? [])
      .filter(
        (c) =>
          !c.muted &&
          !c.is_archived &&
          c.id !== this.openChannelId() &&
          // Admins see private channels they're not in, but they don't count as unread.
          (c.visibility === 'everyone' || c.is_member),
      )
      .reduce((sum, c) => sum + c.unread, 0),
  );

  private sub: Subscription | null = null;

  constructor() {
    effect((onCleanup) => {
      const clubId = this.club.hasAccess() ? this.club.clubId() : null;
      this.sub?.unsubscribe();
      this.channels.set(null);
      if (!clubId) return;
      this.sub = this.data
        .clubChanges(clubId)
        .pipe(debounceTime(500))
        .subscribe(() => void this.refresh());
      // Coming back to the tab: catch up (the socket may have slept).
      const onVisible = () => document.visibilityState === 'visible' && void this.refresh();
      document.addEventListener('visibilitychange', onVisible);
      onCleanup(() => {
        this.sub?.unsubscribe();
        document.removeEventListener('visibilitychange', onVisible);
      });
    });
  }

  async refresh(): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId) return;
    try {
      this.channels.set(await this.data.overview(clubId));
      this.error.set(false);
    } catch (e) {
      console.error(e);
      if (!this.channels()) this.error.set(true);
    }
  }

  /** Optimistically clears a channel's badge (the server is told separately). */
  clearUnread(channelId: string): void {
    this.channels.update((list) =>
      list ? list.map((c) => (c.id === channelId ? { ...c, unread: 0 } : c)) : list,
    );
  }

  setMutedLocally(channelId: string, muted: boolean): void {
    this.channels.update((list) =>
      list ? list.map((c) => (c.id === channelId ? { ...c, muted } : c)) : list,
    );
  }
}
