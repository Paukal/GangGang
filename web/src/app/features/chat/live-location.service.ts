import { Injectable, inject, signal, effect, untracked } from '@angular/core';
import { AuthService } from '../../core/auth.service';
import { chatNow } from './chat-clock';
import { isSealed, SealedChatService } from './sealed-chat.service';
import { ChatData, type Message } from './chat.data';

export interface Position {
  lat: number;
  lng: number;
  acc: number;
}

/** Sends at most every 10 s, and at least every 60 s while the position is known. */
const MIN_GAP_MS = 10_000;
const MAX_GAP_MS = 60_000;
/** Movement below this (metres) isn't worth an update before MAX_GAP_MS. */
const MIN_MOVE_M = 15;

/** One-off: the phone's current position (asks for permission the first time). */
export function currentPosition(): Promise<Position> {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) {
      reject(new Error("This phone or browser can't share its location."));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }),
      (e) => reject(e),
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 15_000 },
    );
  });
}

export function locationError(e: unknown): string {
  const code = (e as GeolocationPositionError | null)?.code;
  if (code === 1)
    return 'Location access is blocked. Allow it for GangGang in your phone or browser settings.';
  if (code === 3)
    return "Couldn't find your location in time. Try again outdoors or with Wi-Fi on.";
  return "Couldn't get your location.";
}

function metres(a: Position, b: Position): number {
  const rad = Math.PI / 180;
  const x = (b.lng - a.lng) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  const y = (b.lat - a.lat) * rad;
  return Math.sqrt(x * x + y * y) * 6_371_000;
}

/**
 * Keeps your live location share moving while GangGang is open (phones pause web apps in the
 * background, so the pin waits there). A share resumes only in a tab that opted in.
 */
@Injectable({ providedIn: 'root' })
export class LiveLocationService {
  private readonly data = inject(ChatData);

  private readonly auth = inject(AuthService);
  private readonly secure = inject(SealedChatService);
  readonly active = signal<{
    messageId: string;
    until: number;
    user: string;
    session: number;
    row: Message;
  } | null>(null);
  private updating?: object;

  private watchGeneration = 0;
  private remembered(user: string) {
    try {
      return sessionStorage.getItem('gg-live:' + user);
    } catch {
      return null;
    }
  }

  constructor() {
    let seen = this.secure.revision();
    effect(() => {
      const revision = this.secure.revision();
      if (revision === seen) return;
      seen = revision;
      untracked(() => {
        const active = this.active();
        if (active && isSealed(active.row)) this.clear();
      });
    });
    effect(() => {
      const session = this.auth.generation();
      untracked(() => {
        const active = this.active();
        if (active && active.session !== session) this.clear();
      });
    });
  }

  private watchId: number | null = null;
  private endTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSent: { at: number; pos: Position } | null = null;
  private resumedSession: number | null = null;

  /** On app start: continue only the share this tab chose to transmit. */
  async resume(userId: string): Promise<void> {
    const session = this.auth.generation();
    if (this.resumedSession === session || this.auth.user()?.id !== userId) return;
    const rememberedShare = this.remembered(userId);
    if (!rememberedShare) return;
    this.resumedSession = session;
    const generation = this.watchGeneration;
    try {
      const shares = await this.data.myLiveShares(userId);
      const share = shares.find((row) => row.id === rememberedShare);
      if (
        share &&
        generation === this.watchGeneration &&
        !this.active() &&
        this.auth.generation() === session &&
        this.auth.user()?.id === userId &&
        this.remembered(userId) === rememberedShare
      )
        this.start(share);
    } catch {
      // Not critical: the share just won't move until it's opened again.
    }
  }

  start(row: Message, first?: Position): void {
    const deadline = isSealed(row) ? row.sealed_live_until : row.live_until;
    if (!deadline || !row.sender_id || row.sender_id !== this.auth.user()?.id) return;
    if (!isSealed(row) && !row.location) return;
    const until = Date.parse(deadline);
    this.clear();
    if (!Number.isFinite(until) || until <= chatNow() || !('geolocation' in navigator)) return;
    try {
      sessionStorage.setItem('gg-live:' + row.sender_id, row.id);
    } catch {
      /* No automatic resume. */
    }
    const generation = this.watchGeneration;
    const session = this.auth.generation();
    this.active.set({ messageId: row.id, until, user: row.sender_id, session, row });
    this.lastSent = first ? { at: chatNow(), pos: first } : null;
    this.watchId = navigator.geolocation.watchPosition(
      (p) =>
        generation === this.watchGeneration &&
        void this.onPosition({
          lat: p.coords.latitude,
          lng: p.coords.longitude,
          acc: p.coords.accuracy,
        }),
      () => undefined,
      { enableHighAccuracy: true, maximumAge: 5_000 },
    );
    this.endTimer = setTimeout(() => {
      if (this.watchGeneration === generation) this.clear();
    }, until - chatNow());
  }

  async stop(): Promise<void> {
    const a = this.active();
    this.clear();
    if (a && a.session === this.auth.generation()) await this.data.stopLiveLocation(a.messageId);
  }

  private async onPosition(pos: Position): Promise<void> {
    const a = this.active();
    if (!a || this.updating || a.session !== this.auth.generation()) return;
    if (chatNow() >= a.until) {
      this.clear();
      return;
    }
    const last = this.lastSent;
    const gap = last ? chatNow() - last.at : Infinity;
    // Keep an hour of continuous movement under a full 256-key pool,
    // including for a recipient who is asleep throughout the share.
    const spacing = isSealed(a.row) ? 20_000 : MIN_GAP_MS;
    if (last && (gap < spacing || (gap < MAX_GAP_MS && metres(last.pos, pos) < MIN_MOVE_M))) return;
    this.lastSent = { at: chatNow(), pos };
    const updating = (this.updating = {});
    const current = () =>
      this.active() === a && a.session === this.auth.generation() && chatNow() < a.until;
    try {
      if (isSealed(a.row)) {
        const row = await this.secure.revise(
          a.user,
          a.row,
          { ...pos, at: new Date(chatNow()).toISOString() },
          current,
        );
        if (current()) this.active.set({ ...a, row });
      } else if (a.row.location) {
        // Only a previously started, explicitly plaintext pin uses the old API.
        await this.data.updateLiveLocation(a.user, a.messageId, pos, current);
      }
    } catch (e) {
      if (this.active() !== a) return;
      const code = (e as { code?: string })?.code;
      if (isSealed(a.row) && code === 'P7503') {
        // A timed-out request may have committed. Refresh only the original share.
        this.lastSent = null;
        try {
          const shares = await this.data.myLiveShares(a.user);
          if (!current()) return;
          const row = shares.find(
            (item) =>
              item.id === a.messageId &&
              isSealed(item) &&
              item.client_id === a.row.client_id &&
              item.channel_id === a.row.channel_id &&
              item.sender_id === a.user,
          );
          if (row && row.sealed_live_until === a.row.sealed_live_until)
            this.active.set({ ...a, row });
          else this.clear();
        } catch {
          /* Retry on the next position after a connection loss. */
        }
        return;
      }
      if (isSealed(a.row) && (code === 'P7505' || code === 'P7507')) {
        // Wait for the next eligible position. Never skip a member of
        // the approved audience or switch to unencrypted updates.
        return;
      }
      const status = (e as { status?: number })?.status;
      if (e instanceof TypeError || status === 0 || (status && status >= 500)) {
        // Keep watching during an outage. A later fix will retry with current coordinates.
        this.lastSent = null;
      } else this.clear();
    } finally {
      if (this.updating === updating) this.updating = undefined;
    }
  }

  private clear(): void {
    this.watchGeneration++;
    const active = this.active();
    if (active && this.remembered(active.user) === active.messageId) {
      try {
        sessionStorage.removeItem('gg-live:' + active.user);
      } catch {
        /* Optional storage. */
      }
    }
    this.updating = undefined;
    if (this.watchId !== null) navigator.geolocation.clearWatch(this.watchId);
    this.watchId = null;
    if (this.endTimer) clearTimeout(this.endTimer);
    this.endTimer = null;
    this.lastSent = null;
    this.active.set(null);
  }
}
