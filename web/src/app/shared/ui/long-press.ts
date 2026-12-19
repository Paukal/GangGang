import { Directive, ElementRef, inject, output } from '@angular/core';

const HOLD_MS = 500;

/**
 * Long-press (touch / pen), or right-click with a mouse. The tap that ends a long press
 * is swallowed, so a long-pressed link doesn't also open.
 */
@Directive({
  selector: '[appLongPress]',
  host: {
    class: 'long-press',
    '(pointerdown)': 'down($event)',
    '(pointermove)': 'move($event)',
    '(pointerup)': 'cancel()',
    '(pointercancel)': 'cancel()',
    '(pointerleave)': 'cancel()',
    '(contextmenu)': 'context($event)',
  },
})
export class LongPress {
  readonly appLongPress = output<void>();
  private readonly el = inject(ElementRef<HTMLElement>);
  private timer: ReturnType<typeof setTimeout> | null = null;
  private start = { x: 0, y: 0 };
  /** Fired by the timer; the contextmenu that follows on Android is then ignored. */
  private fired = 0;

  protected down(e: PointerEvent): void {
    if (e.pointerType === 'mouse') return;
    this.start = { x: e.clientX, y: e.clientY };
    this.cancel();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.fire();
    }, HOLD_MS);
  }

  protected move(e: PointerEvent): void {
    if (this.timer && Math.hypot(e.clientX - this.start.x, e.clientY - this.start.y) > 10) {
      this.cancel();
    }
  }

  protected cancel(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  protected context(e: Event): void {
    e.preventDefault();
    this.cancel();
    if (Date.now() - this.fired > 1000) this.fire();
  }

  private fire(): void {
    this.fired = Date.now();
    // Swallow the click that ends this press.
    const swallow = (ev: Event) => {
      if (this.el.nativeElement.contains(ev.target as Node)) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    };
    window.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 800);
    navigator.vibrate?.(10);
    this.appLongPress.emit();
  }
}
