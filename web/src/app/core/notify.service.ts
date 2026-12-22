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
  }

  success(message: string): void {
    this.snackBar.open(message, undefined, { duration: 3000 });
  }

  error(err: unknown, fallback = 'Something went wrong. Please try again.'): void {
    console.error(err);
    this.snackBar.open(errorMessage(err, fallback), 'Dismiss', { duration: 6000 });
  }

  /** Already done: shows "message · Undo" for a few seconds and calls `undo` if tapped. */
  undoable(message: string, undo: () => unknown): void {
    const generation = this.auth.generation();
    const ref = this.snackBar.open(message, 'Undo', { duration: UNDO_MS });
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
