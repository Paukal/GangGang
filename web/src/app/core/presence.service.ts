import { Injectable, computed, effect, inject, signal } from '@angular/core';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { AuthService } from './auth.service';
import { ClubService } from './club.service';
import { SUPABASE } from './supabase';

/** How often the app bumps profiles.last_seen_at while it's open. */
const LAST_SEEN_EVERY_MS = 4 * 60_000;
/** How often it re-reads everyone's last_seen_at while it's open. */
const RELOAD_EVERY_MS = 2 * 60_000;
/** Still shown as online this long after leaving the app (like Messenger). */
const GRACE_MS = 5 * 60_000;
/** A hidden app (e.g. a background tab on a computer) stays online this long. */
const HIDDEN_ONLINE_MS = 5 * 60_000;
/** Counted in Around now this long after a notification reached their phone. */
const PHONE_AROUND_MS = 15 * 60_000;
/** "Phone connected" hints older than this aren't shown. */
const REACHABLE_MAX_MS = 12 * 60 * 60_000;

/**
 * Who's online: everyone with the app open, plus anyone who left it in the last 5 minutes. Uses
 * Realtime Presence on the private topic presence:{club_id} (club members only). A hidden app
 * leaves after 5 minutes (phones usually suspend it sooner; Realtime notices within about 30 s).
 * Also keeps your last_seen_at fresh for "Active 15 min ago".
 */
@Injectable({ providedIn: 'root' })
export class PresenceService {
  private readonly auth = inject(AuthService);
  private readonly supabase = inject(SUPABASE);
  private readonly club = inject(ClubService);

  private readonly visible = signal(document.visibilityState === 'visible');
  private readonly channel = signal<RealtimeChannel | null>(null);
  private readonly subscribed = signal(false);
  private readonly ids = signal<ReadonlySet<string>>(new Set());
  /** user id → last active (ms), from profiles plus people seen leaving. */
  private readonly lastSeen = signal<ReadonlyMap<string, number>>(new Map());
  /** user id → when a notification last reached their phone (ms). */
  private readonly reachable = signal<ReadonlyMap<string, number>>(new Map());
  /** Ticks every 30 s so "5m" labels stay current. */
  readonly now = signal(Date.now());

  /** User ids of members online: in the app now, or left it less than 5 minutes ago. */
  readonly online = computed<ReadonlySet<string>>(() => {
    const now = this.now();
    const out = new Set(this.ids());
    for (const [id, at] of this.lastSeen()) if (now - at < GRACE_MS) out.add(id);
    return out;
  });
  readonly count = computed(() => this.online().size);

  constructor() {
    document.addEventListener('visibilitychange', () => {
      this.visible.set(document.visibilityState === 'visible');
    });

    effect((onCleanup) => {
      const clubId = this.club.hasAccess() ? this.club.clubId() : null;
      const me = this.club.profile()?.id;
      const generation = this.auth.generation();
      this.lastSeen.set(new Map());
      this.reachable.set(new Map());
      if (!clubId || !me) return;
      const ch = this.supabase.channel(`presence:${clubId}`, {
        config: { private: true, presence: { key: me } },
      });
      ch.on('presence', { event: 'sync' }, () => {
        if (generation !== this.auth.generation()) return;
        const next = new Set(Object.keys(ch.presenceState()));
        // Whoever just left was active until now.
        const left = [...this.ids()].filter((id) => !next.has(id));
        if (left.length) {
          const seen = new Map(this.lastSeen());
          for (const id of left) seen.set(id, Date.now());
          this.lastSeen.set(seen);
        }
        this.ids.set(next);
      });
      ch.subscribe((status) => {
        if (generation === this.auth.generation()) this.subscribed.set(status === 'SUBSCRIBED');
      });
      this.channel.set(ch);
      onCleanup(() => {
        this.channel.set(null);
        this.subscribed.set(false);
        this.ids.set(new Set());
        void this.supabase.removeChannel(ch);
      });
    });

    // Online while the app is on screen; when hidden, for 5 more minutes (if it keeps running).
    effect((onCleanup) => {
      const ch = this.channel();
      if (!ch || !this.subscribed()) return;
      if (this.visible()) {
        void ch.track({ since: new Date().toISOString() });
        return;
      }
      const timer = setTimeout(() => void ch.untrack(), HIDDEN_ONLINE_MS);
      onCleanup(() => clearTimeout(timer));
    });

    // Everyone's last active time: on start and every couple of minutes while visible.
    effect((onCleanup) => {
      const generation = this.auth.generation();
      if (!this.club.hasAccess() || !this.visible()) return;
      void this.loadLastSeen();
      const timer = setInterval(() => {
        if (generation === this.auth.generation()) void this.loadLastSeen();
      }, RELOAD_EVERY_MS);
      const tick = setInterval(() => this.now.set(Date.now()), 30_000);
      this.now.set(Date.now());
      onCleanup(() => {
        clearInterval(timer);
        clearInterval(tick);
      });
    });

    // Last seen: now, every few minutes while visible, and when the app is hidden.
    effect((onCleanup) => {
      const generation = this.auth.generation();
      if (!this.club.hasAccess()) return;
      void this.touch();
      if (!this.visible()) return;
      const timer = setInterval(() => {
        if (generation === this.auth.generation()) void this.touch();
      }, LAST_SEEN_EVERY_MS);
      onCleanup(() => clearInterval(timer));
    });
  }

  /** In the app now, or left it less than 5 minutes ago. */
  isOnline(userId: string | null | undefined): boolean {
    return !!userId && this.online().has(userId);
  }

  /**
   * Not in the app, but a notification reached their phone in the last 15 minutes (after they
   * last used the app): "kinda around". Shown in Around now with a grey dot.
   */
  isPhoneAround(userId: string | null | undefined): boolean {
    if (!userId || this.isOnline(userId)) return false;
    const at = this.reachable().get(userId);
    return !!at && at > (this.lastSeen().get(userId) ?? 0) && this.now() - at < PHONE_AROUND_MS;
  }

  /**
   * "Phone connected 5 minutes ago" for an offline member: a notification reached their phone
   * after they last used the app. Null when online, unknown, or older than 12 hours.
   */
  reachableText(userId: string | null | undefined): string | null {
    if (!userId || this.isOnline(userId)) return null;
    const at = this.reachable().get(userId);
    if (!at || at <= (this.lastSeen().get(userId) ?? 0)) return null;
    if (this.now() - at > REACHABLE_MAX_MS) return null;
    const { n, unit } = since(at, this.now());
    return `Phone connected ${n} ${unit}${n === 1 ? '' : 's'} ago`;
  }

  /** When an offline member was last active (ms), if known. */
  lastSeenOf(userId: string | null | undefined): number | null {
    return userId ? (this.lastSeen().get(userId) ?? null) : null;
  }

  /** "Active now" / "Active 5 minutes ago" / … for a member, or null. */
  activeText(userId: string | null | undefined): string | null {
    const at = this.lastSeenOf(userId);
    return activeLabel(this.isOnline(userId), at ? new Date(at).toISOString() : null, this.now());
  }

  /** "5m", "6h", "2d" for an offline member; null when online or unknown. */
  shortAgo(userId: string | null | undefined): string | null {
    if (!userId || this.isOnline(userId)) return null;
    const at = this.lastSeenOf(userId);
    return at ? shortAgo(at, this.now()) : null;
  }

  private async loadLastSeen(): Promise<void> {
    const generation = this.auth.generation();
    const { data, error } = await this.supabase
      .from('profiles')
      .select('id, last_seen_at, reachable_at');
    if (generation !== this.auth.generation()) return;
    if (error) {
      console.warn('Could not load last seen', error.message);
      return;
    }
    const seen = new Map(this.lastSeen());
    for (const p of data) {
      if (!p.last_seen_at) continue;
      const at = Date.parse(p.last_seen_at);
      if (at > (seen.get(p.id) ?? 0)) seen.set(p.id, at);
    }
    this.lastSeen.set(seen);
    const reach = new Map<string, number>();
    for (const p of data) if (p.reachable_at) reach.set(p.id, Date.parse(p.reachable_at));
    this.reachable.set(reach);
  }

  private async touch(): Promise<void> {
    const { error } = await this.supabase.rpc('touch_last_seen');
    if (error) console.warn('touch_last_seen failed', error.message);
  }
}

/** Whole minutes / hours / days since a time (at least 1 minute). */
function since(at: number, now: number): { n: number; unit: 'minute' | 'hour' | 'day' } {
  const min = Math.max(1, Math.floor((now - at) / 60_000));
  if (min < 60) return { n: min, unit: 'minute' };
  const h = Math.floor(min / 60);
  if (h < 24) return { n: h, unit: 'hour' };
  return { n: Math.floor(h / 24), unit: 'day' };
}

/** "Active now", "Active 5 minutes ago", "Active 3 hours ago", "Active 2 days ago", or null. */
export function activeLabel(
  online: boolean,
  lastSeenAt: string | null | undefined,
  now = Date.now(),
): string | null {
  if (online) return 'Active now';
  if (!lastSeenAt) return null;
  const { n, unit } = since(Date.parse(lastSeenAt), now);
  return `Active ${n} ${unit}${n === 1 ? '' : 's'} ago`;
}

/** "5m", "6h", "2d". */
export function shortAgo(at: number, now = Date.now()): string {
  const { n, unit } = since(at, now);
  return `${n}${unit[0]}`;
}
