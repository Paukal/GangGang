import { Injectable, inject } from '@angular/core';
import { Router, Scroll } from '@angular/router';
import { ViewportScroller } from '@angular/common';

/**
 * Back/forward returns to where you were on the page; new pages start at the top.
 * Pages load their data after they appear, so the saved position may not exist yet:
 * keep trying for a moment until the page is tall enough (or the user scrolls).
 */
@Injectable({ providedIn: 'root' })
export class ScrollMemory {
  private readonly router = inject(Router);
  private readonly viewport = inject(ViewportScroller);
  private cancel: (() => void) | null = null;

  start(): void {
    this.router.events.subscribe((e) => {
      if (!(e instanceof Scroll)) return;
      this.cancel?.();
      if (e.position) this.restore(e.position);
      else if (e.anchor) this.viewport.scrollToAnchor(e.anchor);
      else this.viewport.scrollToPosition([0, 0]);
    });
  }

  private restore([x, y]: [number, number]): void {
    const until = performance.now() + 2000;
    let frame = 0;
    const stop = () => {
      cancelAnimationFrame(frame);
      removeEventListener('wheel', stop);
      removeEventListener('touchstart', stop);
      this.cancel = null;
    };
    const step = () => {
      this.viewport.scrollToPosition([x, y]);
      const reached = Math.abs(scrollY - y) < 2;
      if (reached || performance.now() > until) return stop();
      frame = requestAnimationFrame(step);
    };
    // The user taking over ends the attempt.
    addEventListener('wheel', stop, { passive: true });
    addEventListener('touchstart', stop, { passive: true });
    this.cancel = stop;
    step();
  }
}
