import { Injectable, inject } from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { AuthService } from './auth.service';

const UNDO_MS = 5000;

/** Short, non-blocking feedback messages. */
@Injectable({ providedIn: 'root' })
export class NotifyService {
  private readonly snackBar = inject(MatSnackBar);
  private readonly auth = inject(AuthService);
  /** Deferred actions still waiting for their Undo time to pass. */
  private readonly pending = new Set<() => void>();

  constructor() {
    // Leaving the app (or closing it) runs whatever is still waiting, so nothing is lost.
    const flush = () => [...this.pending].forEach((run) => run());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush();
    });
    window.addEventListener('pagehide', flush);
    this.swipeToDismiss();
  }

  /** Any message at the bottom can be swiped sideways to get rid of it. */
  private swipeToDismiss(): void {
    let box: HTMLElement | null = null;
    let x0 = 0;
    let y0 = 0;
    let dx = 0;
    let sideways = false;
    document.addEventListener(
      'touchstart',
      (e) => {
        const t = e.target as Element | null;
        box = t?.closest?.('.mat-mdc-snack-bar-container') ?? null;
        if (!box || t?.closest('button')) {
          box = null;
          return;
        }
        x0 = e.touches[0].clientX;
        y0 = e.touches[0].clientY;
        dx = 0;
        sideways = false;
        box.style.transition = 'none';
      },
      { passive: true },
    );
    document.addEventListener(
      'touchmove',
      (e) => {
        if (!box) return;
        dx = e.touches[0].clientX - x0;
        const dy = e.touches[0].clientY - y0;
        if (!sideways && Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) sideways = true;
        if (!sideways) return;
        box.style.transform = `translateX(${dx}px)`;
        box.style.opacity = String(Math.max(0.2, 1 - Math.abs(dx) / 240));
      },
      { passive: true },
    );
    const end = () => {
      if (!box) return;
      const el = box;
      box = null;
      el.style.transition = 'transform 160ms ease, opacity 160ms ease';
      if (sideways && Math.abs(dx) > 70) {
        el.style.transform = `translateX(${dx > 0 ? 120 : -120}%)`;
        el.style.opacity = '0';
        setTimeout(() => this.snackBar.dismiss(), 150);
      } else {
        el.style.transform = '';
        el.style.opacity = '';
      }
    };
    document.addEventListener('touchend', end, { passive: true });
    document.addEventListener('touchcancel', end, { passive: true });
  }

  success(message: string): void {
    this.snackBar.open(message, undefined, { duration: 3000 });
  }

  error(err: unknown, fallback = 'Something went wrong. Please try again.'): void {
    console.error(err);
    this.snackBar.open(errorMessage(err, fallback), 'Dismiss', { duration: 6000 });
  }

  /** Already done: shows "message · Undo" for a few seconds and calls `undo` if tapped. */
  undoable(message: string, undo: () => unknown, duration = UNDO_MS): void {
    const generation = this.auth.generation();
    const ref = this.snackBar.open(message, 'Undo', { duration });
    ref.onAction().subscribe(() => {
      if (generation === this.auth.generation()) void undo();
    });
  }

  /**
   * Not done yet: the caller has already hidden the thing on screen. `commit` runs after a few
   * seconds (or as soon as the app goes to the background); tapping Undo runs `cancel` instead.
   */
  deferred(message: string, commit: () => Promise<unknown>, cancel: () => void): void {
    const generation = this.auth.generation();
    const active = () => generation === this.auth.generation();
    let settled = false;
    const run = () => {
      if (settled) return;
      settled = true;
      this.pending.delete(run);
      clearTimeout(timer);
      if (!active()) return;
      commit().catch((e) => {
        if (!active()) return;
        cancel();
        this.error(e);
      });
    };
    const timer = setTimeout(run, UNDO_MS);
    this.pending.add(run);
    const ref = this.snackBar.open(message, 'Undo', { duration: UNDO_MS });
    ref.onAction().subscribe(() => {
      if (settled) return;
      settled = true;
      this.pending.delete(run);
      clearTimeout(timer);
      if (active()) cancel();
    });
  }
}

export function errorMessage(
  err: unknown,
  fallback = 'Something went wrong. Please try again.',
): string {
  if (
    err &&
    typeof err === 'object' &&
    'message' in err &&
    typeof err.message === 'string' &&
    err.message
  ) {
    return err.message;
  }
  return fallback;
}
