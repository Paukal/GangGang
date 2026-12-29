import { DestroyRef, Injectable, effect, inject } from '@angular/core';
import { ClubService } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { EventsData } from './events.data';

/** Don't ask the phone for its location more often than this. */
const THROTTLE_MS = 3 * 60_000;

/**
 * Automatic check-in: whenever the app is opened (or comes back to the front) while an event
 * with a map spot is on, it checks where the phone is and checks you in if you're nearby.
 * A web app can't watch location in the background, so this only happens while it's open.
 */
@Injectable({ providedIn: 'root' })
export class AutoCheckinService {
  private readonly club = inject(ClubService);
  private readonly data = inject(EventsData);
  private readonly notify = inject(NotifyService);
  private lastTry = 0;
  private running = false;

  constructor() {
    effect(() => {
      if (this.club.hasAccess() && this.club.clubId()) void this.run();
    });
    const onVisible = () => {
      if (document.visibilityState === 'visible' && this.club.hasAccess()) void this.run();
    };
    document.addEventListener('visibilitychange', onVisible);
    inject(DestroyRef).onDestroy(() => document.removeEventListener('visibilitychange', onVisible));
  }

  private async run(): Promise<void> {
    if (this.running || Date.now() - this.lastTry < THROTTLE_MS) return;
    if (!('geolocation' in navigator)) return;
    this.running = true;
    try {
      // Only ask for the location when there's something to check in to.
      if (!(await this.data.autoCheckInPending())) return;
      const state = await navigator.permissions
        ?.query({ name: 'geolocation' })
        .then((p) => p.state)
        .catch(() => 'prompt');
      if (state === 'denied') return;
      this.lastTry = Date.now();
      const pos = await new Promise<GeolocationPosition>((resolve, reject) =>
        navigator.geolocation.getCurrentPosition(resolve, reject, {
          enableHighAccuracy: true,
          timeout: 20_000,
          maximumAge: 30_000,
        }),
      );
      const done = await this.data.autoCheckIn(
        pos.coords.latitude,
        pos.coords.longitude,
        pos.coords.accuracy,
      );
      for (const e of done) this.notify.success(`📍 Checked in at ${e.title}`);
    } catch {
      // No fix, no permission or offline: "I'm here" still works.
    } finally {
      this.running = false;
    }
  }
}
