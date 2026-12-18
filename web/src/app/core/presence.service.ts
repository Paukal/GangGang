import { Injectable, computed, effect, inject, signal } from '@angular/core';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { ClubService } from './club.service';
import { SUPABASE } from './supabase';

/** How often the app bumps profiles.last_seen_at while it's open. */
const LAST_SEEN_EVERY_MS = 4 * 60_000;

/**
 * Who's online: everyone with the app open and on screen. Uses Realtime Presence on the
 * private topic presence:{club_id} (club members only). You leave when the app is hidden,
 * closed, or its connection drops (Realtime notices within about 30 s).
 * Also keeps your last_seen_at fresh for "Active 15 min ago".
 */
@Injectable({ providedIn: 'root' })
export class PresenceService {
  private readonly supabase = inject(SUPABASE);
  private readonly club = inject(ClubService);

  private readonly visible = signal(document.visibilityState === 'visible');
  private readonly channel = signal<RealtimeChannel | null>(null);
  private readonly subscribed = signal(false);
  private readonly ids = signal<ReadonlySet<string>>(new Set());

  /** User ids of members online right now. */
  readonly online = this.ids.asReadonly();
  readonly count = computed(() => this.ids().size);

  constructor() {
    document.addEventListener('visibilitychange', () => {
      this.visible.set(document.visibilityState === 'visible');
    });

    effect((onCleanup) => {
      const clubId = this.club.hasAccess() ? this.club.clubId() : null;
      const me = this.club.profile()?.id;
      if (!clubId || !me) return;
      const ch = this.supabase.channel(`presence:${clubId}`, {
        config: { private: true, presence: { key: me } },
      });
      ch.on('presence', { event: 'sync' }, () => {
        this.ids.set(new Set(Object.keys(ch.presenceState())));
      });
      ch.subscribe((status) => this.subscribed.set(status === 'SUBSCRIBED'));
      this.channel.set(ch);
      onCleanup(() => {
        this.channel.set(null);
        this.subscribed.set(false);
        this.ids.set(new Set());
        void this.supabase.removeChannel(ch);
      });
    });

    // Show as online only while the app is on screen.
    effect(() => {
      const ch = this.channel();
      if (!ch || !this.subscribed()) return;
      if (this.visible()) void ch.track({ since: new Date().toISOString() });
      else void ch.untrack();
    });

    // Last seen: now, every few minutes while visible, and when the app is hidden.
    effect((onCleanup) => {
      if (!this.club.hasAccess()) return;
      void this.touch();
      if (!this.visible()) return;
      const timer = setInterval(() => void this.touch(), LAST_SEEN_EVERY_MS);
      onCleanup(() => clearInterval(timer));
    });
  }

  isOnline(userId: string | null | undefined): boolean {
    return !!userId && this.ids().has(userId);
  }

  private async touch(): Promise<void> {
    const { error } = await this.supabase.rpc('touch_last_seen');
    if (error) console.warn('touch_last_seen failed', error.message);
  }
}

/** "Active now", "Active 5 min ago", "Active 3 h ago", "Active 2 days ago", or null. */
export function activeLabel(
  online: boolean,
  lastSeenAt: string | null | undefined,
  now = Date.now(),
): string | null {
  if (online) return 'Active now';
  if (!lastSeenAt) return null;
  const min = Math.max(1, Math.round((now - Date.parse(lastSeenAt)) / 60_000));
  if (min < 60) return `Active ${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `Active ${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'Active yesterday' : `Active ${d} days ago`;
}
