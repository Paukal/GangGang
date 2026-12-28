import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { Subject, Subscription, debounceTime } from 'rxjs';
import { AuthService } from '../../core/auth.service';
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
  private readonly auth = inject(AuthService);

  private readonly overview = signal<{
    generation: number;
    channels: ChannelOverview[] | null;
    error: boolean;
  } | null>(null);
  private readonly currentOverview = computed(() => {
    const state = this.overview();
    return state?.generation === this.auth.generation() && this.club.hasAccess() ? state : null;
  });
  readonly channels = computed(() => this.currentOverview()?.channels ?? null);
  readonly error = computed(() => this.currentOverview()?.error ?? false);
  /** Channel the user is looking at: its new messages don't count as unread. */
  readonly openChannelId = signal<string | null>(null);
  readonly settingsChanges = new Subject<string>();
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
      const generation = this.auth.generation();
      this.sub?.unsubscribe();
      this.openChannelId.set(null);
      if (!clubId) return;
      this.sub = this.data
        .clubChanges(clubId, (id) => {
          if (
            generation === this.auth.generation() &&
            clubId === this.club.clubId() &&
            this.club.hasAccess()
          )
            this.settingsChanges.next(id);
        })
        .pipe(debounceTime(500))
        .subscribe(() => {
          if (generation === this.auth.generation()) void this.refresh();
        });
      // Coming back to the tab: catch up (the socket may have slept).
      const onVisible = () =>
        generation === this.auth.generation() &&
        document.visibilityState === 'visible' &&
        void this.refresh();
      document.addEventListener('visibilitychange', onVisible);
      onCleanup(() => {
        this.sub?.unsubscribe();
        document.removeEventListener('visibilitychange', onVisible);
      });
    });
  }

  private refreshVersion = 0;
  async refresh(): Promise<void> {
    const request = ++this.refreshVersion;
    const clubId = this.club.clubId();
    const generation = this.auth.generation();
    const active = () =>
      request === this.refreshVersion &&
      generation === this.auth.generation() &&
      this.club.hasAccess() &&
      clubId === this.club.clubId();
    if (!clubId || !active()) return;
    try {
      const channels = await this.data.overview(clubId);
      if (active()) this.overview.set({ generation, channels, error: false });
    } catch (e) {
      if (active()) {
        console.error(e);
        if (!this.channels()) this.overview.set({ generation, channels: null, error: true });
      }
    }
  }

  /** Optimistically clears a channel's badge (the server is told separately). */
  clearUnread(channelId: string): void {
    const state = this.currentOverview();
    if (state?.channels)
      this.overview.set({
        ...state,
        channels: state.channels.map((c) => (c.id === channelId ? { ...c, unread: 0 } : c)),
      });
  }

  setMutedLocally(channelId: string, muted: boolean): void {
    const state = this.currentOverview();
    if (state?.channels)
      this.overview.set({
        ...state,
        channels: state.channels.map((c) => (c.id === channelId ? { ...c, muted } : c)),
      });
  }
}
