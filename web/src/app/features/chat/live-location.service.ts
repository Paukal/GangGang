import { Injectable, inject, signal } from '@angular/core';
import { ChatData } from './chat.data';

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
 * background, so the pin waits there). One share at a time; picks up again when the app reopens.
 */
@Injectable({ providedIn: 'root' })
export class LiveLocationService {
  private readonly data = inject(ChatData);

  /** The running share, if any. */
  readonly active = signal<{ messageId: string; until: number } | null>(null);

  private watchId: number | null = null;
  private endTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSent: { at: number; pos: Position } | null = null;
  private resumedFor: string | null = null;

  /** On app start: continue a share that's still running. */
  async resume(userId: string): Promise<void> {
    if (this.resumedFor === userId) return;
    this.resumedFor = userId;
    try {
      const [share] = await this.data.myLiveShares(userId);
      if (share && !this.active()) this.start(share.id, Date.parse(share.live_until));
    } catch {
      // Not critical: the share just won't move until it's opened again.
    }
  }

  start(messageId: string, until: number, first?: Position): void {
    this.clear();
    if (until <= Date.now() || !('geolocation' in navigator)) return;
    this.active.set({ messageId, until });
    this.lastSent = first ? { at: Date.now(), pos: first } : null;
    this.watchId = navigator.geolocation.watchPosition(
      (p) =>
        void this.onPosition({
          lat: p.coords.latitude,
          lng: p.coords.longitude,
          acc: p.coords.accuracy,
        }),
      () => undefined,
      { enableHighAccuracy: true, maximumAge: 5_000 },
    );
    this.endTimer = setTimeout(() => this.clear(), until - Date.now());
  }

  async stop(): Promise<void> {
    const a = this.active();
    this.clear();
    if (a) await this.data.stopLiveLocation(a.messageId);
  }

  private async onPosition(pos: Position): Promise<void> {
    const a = this.active();
    if (!a) return;
    if (Date.now() >= a.until) {
      this.clear();
      return;
    }
    const last = this.lastSent;
    const gap = last ? Date.now() - last.at : Infinity;
    if (last && (gap < MIN_GAP_MS || (gap < MAX_GAP_MS && metres(last.pos, pos) < MIN_MOVE_M)))
      return;
    this.lastSent = { at: Date.now(), pos };
    try {
      await this.data.updateLiveLocation(a.messageId, pos);
    } catch {
      // Ended elsewhere (stopped on another phone, deleted, or a newer share started).
      this.clear();
    }
  }

  private clear(): void {
    if (this.watchId !== null) navigator.geolocation.clearWatch(this.watchId);
    this.watchId = null;
    if (this.endTimer) clearTimeout(this.endTimer);
    this.endTimer = null;
    this.lastSent = null;
    this.active.set(null);
  }
}
