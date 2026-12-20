import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { MatIconModule } from '@angular/material/icon';

/** How far (px, after resistance) you pull before letting go refreshes. */
const TRIGGER = 64;
const MAX = 96;

/**
 * Pull down at the top of a page to refresh it. Wraps the page content; emits `refresh`
 * when let go far enough. Touch only (phones). Off where `disabled` (e.g. a chat, which
 * scrolls itself and loads older messages at the top).
 */
@Component({
  selector: 'app-pull-to-refresh',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIconModule],
  template: `
    <div
      class="ptr"
      aria-hidden="true"
      [class.ready]="ready()"
      [class.spinning]="spinning()"
      [class.moving]="!dragging()"
      [style.transform]="
        'translate(-50%, ' + (offset() - 48) + 'px) rotate(' + offset() * 3 + 'deg)'
      "
      [style.opacity]="offset() ? 1 : 0"
    >
      <mat-icon>refresh</mat-icon>
    </div>
    <ng-content />
  `,
  styles: `
    :host {
      display: block;
      position: relative;
    }
    .ptr {
      position: absolute;
      inset-block-start: 0;
      inset-inline-start: 50%;
      z-index: 3;
      display: grid;
      place-items: center;
      inline-size: 40px;
      block-size: 40px;
      border-radius: 50%;
      background: var(--mat-sys-surface-container-highest);
      color: var(--mat-sys-on-surface-variant);
      box-shadow: var(--mat-sys-level2);
      pointer-events: none;
    }
    .ptr.moving {
      transition:
        transform 0.25s ease,
        opacity 0.25s ease;
    }
    .ptr.ready {
      color: var(--mat-sys-primary);
    }
    .ptr.spinning mat-icon {
      animation: ptr-spin 0.7s linear infinite;
    }
    @keyframes ptr-spin {
      to {
        transform: rotate(360deg);
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .ptr.spinning mat-icon {
        animation: none;
      }
    }
  `,
})
export class PullToRefresh {
  readonly disabled = input(false);
  readonly refresh = output<void>();

  protected readonly pull = signal(0);
  protected readonly dragging = signal(false);
  protected readonly spinning = signal(false);
  protected readonly ready = computed(() => this.pull() >= TRIGGER);
  /** Where the circle sits: follows the finger, or waits at the trigger point while spinning. */
  protected readonly offset = computed(() => (this.spinning() ? TRIGGER : this.pull()));

  private startX = 0;
  private startY = 0;
  private tracking = false;

  constructor() {
    const el = inject(ElementRef<HTMLElement>).nativeElement as HTMLElement;
    const opts = { passive: true } as const;
    const start = (e: TouchEvent) => this.start(e);
    const move = (e: TouchEvent) => this.move(e);
    const end = () => this.end();
    el.addEventListener('touchstart', start, opts);
    el.addEventListener('touchmove', move, opts);
    el.addEventListener('touchend', end, opts);
    el.addEventListener('touchcancel', end, opts);
    inject(DestroyRef).onDestroy(() => {
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', end);
    });
  }

  private start(e: TouchEvent): void {
    if (this.disabled() || this.spinning() || e.touches.length !== 1 || window.scrollY > 0) {
      this.tracking = false;
      return;
    }
    this.tracking = true;
    this.startX = e.touches[0].clientX;
    this.startY = e.touches[0].clientY;
  }

  private move(e: TouchEvent): void {
    if (!this.tracking) return;
    const dx = e.touches[0].clientX - this.startX;
    const dy = e.touches[0].clientY - this.startY;
    // Sideways or upwards, or the page has scrolled: not a pull.
    if (window.scrollY > 0 || (dy < 12 && Math.abs(dx) > Math.abs(dy))) {
      this.cancel();
      return;
    }
    if (dy <= 0) {
      this.pull.set(0);
      return;
    }
    this.dragging.set(true);
    this.pull.set(Math.min(MAX, dy * 0.5));
  }

  private end(): void {
    if (!this.tracking) return;
    const go = this.ready();
    this.cancel();
    if (!go) return;
    navigator.vibrate?.(10);
    this.spinning.set(true);
    this.refresh.emit();
    setTimeout(() => this.spinning.set(false), 700);
  }

  private cancel(): void {
    this.tracking = false;
    this.dragging.set(false);
    this.pull.set(0);
  }
}
