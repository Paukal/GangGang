import { DestroyRef, Directive, ElementRef, inject, input } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { filter, take } from 'rxjs';

/** Swipes starting this close to the screen edge are left to the phone (Android's Back). */
const EDGE = 24;
/** A swipe this long (or a quick flick) switches tabs. */
const DISTANCE = 70;
const FLICK_DISTANCE = 30;
const FLICK_SPEED = 0.4; // px per ms

/**
 * Swipe left/right on a main tab page (Home, Availability, Events, Chat, Profile) to go to the next
 * or previous tab. Only clearly sideways swipes count; anything that scrolls sideways itself
 * (tables, rows of people, photo strips) and sliders keep their own gesture.
 */
@Directive({ selector: '[appTabSwipe]' })
export class TabSwipe {
  /** The tabs, in bottom-bar order. */
  readonly appTabSwipe = input.required<string[]>();

  private readonly el = inject(ElementRef<HTMLElement>).nativeElement as HTMLElement;
  private readonly router = inject(Router);

  private start: { x: number; y: number; t: number; index: number } | null = null;
  /** null: not decided yet; true: a tab swipe; false: something else (scroll). */
  private locked: boolean | null = null;
  private dx = 0;

  constructor() {
    const opts = { passive: false } as const;
    const onStart = (e: TouchEvent) => this.onStart(e);
    const onMove = (e: TouchEvent) => this.onMove(e);
    const onEnd = () => this.onEnd();
    this.el.addEventListener('touchstart', onStart, { passive: true });
    this.el.addEventListener('touchmove', onMove, opts);
    this.el.addEventListener('touchend', onEnd);
    this.el.addEventListener('touchcancel', onEnd);
    inject(DestroyRef).onDestroy(() => {
      this.el.removeEventListener('touchstart', onStart);
      this.el.removeEventListener('touchmove', onMove);
      this.el.removeEventListener('touchend', onEnd);
      this.el.removeEventListener('touchcancel', onEnd);
    });
  }

  private currentIndex(): number {
    const path = this.router.url.split(/[?#]/)[0] || '/';
    return this.appTabSwipe().indexOf(path);
  }

  private onStart(e: TouchEvent): void {
    this.start = null;
    this.locked = null;
    if (e.touches.length !== 1) return;
    const index = this.currentIndex();
    if (index < 0) return;
    const t = e.touches[0];
    if (t.clientX < EDGE || t.clientX > innerWidth - EDGE) return;
    if (this.ownsSideways(e.target as Element | null)) return;
    this.start = { x: t.clientX, y: t.clientY, t: performance.now(), index };
  }

  private onMove(e: TouchEvent): void {
    const s = this.start;
    if (!s || this.locked === false) return;
    const t = e.touches[0];
    const dx = t.clientX - s.x;
    const dy = t.clientY - s.y;
    if (this.locked === null) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      const sideways = Math.abs(dx) > Math.abs(dy) * 1.5;
      const target = s.index + (dx < 0 ? 1 : -1);
      this.locked = sideways && target >= 0 && target < this.appTabSwipe().length;
      if (!this.locked) return;
    }
    e.preventDefault();
    this.dx = dx;
    this.el.style.transition = 'none';
    this.el.style.transform = `translateX(${dx * 0.35}px)`;
    this.el.style.opacity = String(1 - Math.min(Math.abs(dx) / innerWidth, 0.4));
  }

  private onEnd(): void {
    const s = this.start;
    const locked = this.locked;
    this.start = null;
    this.locked = null;
    if (!s || !locked) return;
    const dx = this.dx;
    this.dx = 0;
    const speed = Math.abs(dx) / Math.max(performance.now() - s.t, 1);
    const go = Math.abs(dx) > DISTANCE || (Math.abs(dx) > FLICK_DISTANCE && speed > FLICK_SPEED);
    if (!go) {
      this.settle();
      return;
    }
    const dir = dx < 0 ? 1 : -1;
    const path = this.appTabSwipe()[s.index + dir];
    if (reducedMotion()) {
      this.reset();
      void this.router.navigateByUrl(path);
      return;
    }
    // Slide the old page out, then the new one in from the other side.
    this.el.style.transition = 'transform 120ms ease-in, opacity 120ms ease-in';
    this.el.style.transform = `translateX(${-dir * 30}%)`;
    this.el.style.opacity = '0';
    setTimeout(() => {
      this.router.events
        .pipe(
          filter((e) => e instanceof NavigationEnd),
          take(1),
        )
        .subscribe(() => {
          this.el.style.transition = 'none';
          this.el.style.transform = `translateX(${dir * 30}%)`;
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              this.el.style.transition = 'transform 180ms ease-out, opacity 180ms ease-out';
              this.el.style.transform = '';
              this.el.style.opacity = '';
              setTimeout(() => this.reset(), 200);
            }),
          );
        });
      void this.router.navigateByUrl(path).then((ok) => {
        if (!ok) this.settle();
      });
    }, 120);
  }

  /** Back into place (swipe too short). */
  private settle(): void {
    this.el.style.transition = 'transform 180ms ease-out, opacity 180ms ease-out';
    this.el.style.transform = '';
    this.el.style.opacity = '';
    setTimeout(() => this.reset(), 200);
  }

  private reset(): void {
    this.el.style.transition = '';
    this.el.style.transform = '';
    this.el.style.opacity = '';
  }

  /** The touch started on something with its own sideways gesture. */
  private ownsSideways(target: Element | null): boolean {
    for (let n = target; n && n !== this.el; n = n.parentElement) {
      if (n.matches('input, textarea, select, [contenteditable], mat-slider, .no-tab-swipe'))
        return true;
      if (n.scrollWidth > n.clientWidth + 1) {
        const ox = getComputedStyle(n).overflowX;
        if (ox === 'auto' || ox === 'scroll') return true;
      }
    }
    return false;
  }
}

function reducedMotion(): boolean {
  return matchMedia('(prefers-reduced-motion: reduce)').matches;
}
