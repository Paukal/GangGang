import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { MatIconModule } from '@angular/material/icon';
import { filter, map } from 'rxjs';
import { ChatService } from '../../features/chat/chat.service';
import { Avatar } from '../../shared/ui/avatar';

const POSITION_KEY = 'gg-chat-bubble';
const SIZE = 56;
/** Moves under this many pixels count as a tap, not a drag. */
const DRAG_START = 8;
/** Dropped this close to the × (centre to centre): closed. */
const CLOSE_RADIUS = 60;

interface Position {
  side: 'left' | 'right';
  /** Distance of the bubble's bottom edge from the bottom of the screen. */
  bottom: number;
}

/**
 * A floating General chat bubble (bottom right), with the unread count. Tap: it grows into the
 * chat. Drag it anywhere (it snaps to the nearest side); drop it on the × to hide it until the app
 * is opened again. Not shown in Chat.
 */
@Component({
  selector: 'app-chat-bubble',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIconModule, Avatar],
  template: `
    @if (visible()) {
      <button
        type="button"
        class="bubble"
        [class.dragging]="drag()"
        [class.left]="!drag() && pos().side === 'left'"
        [style.inset-block-end.px]="drag() ? null : pos().bottom"
        [style.inset-inline-start.px]="drag()?.x"
        [style.inset-block-start.px]="drag()?.y"
        [attr.aria-label]="label()"
        (pointerdown)="down($event)"
        (pointermove)="move($event)"
        (pointerup)="up($event)"
        (pointercancel)="cancel()"
        (keydown.enter)="open()"
        (keydown.space)="open()"
        (contextmenu)="$event.preventDefault()"
      >
        @if (general()?.photo_path; as path) {
          <app-avatar [path]="path" name="General" [size]="56" />
        } @else {
          <mat-icon aria-hidden="true">forum</mat-icon>
        }
        @if (unread(); as n) {
          <span class="badge" aria-hidden="true">{{ n > 99 ? '99+' : n }}</span>
        }
      </button>
      @if (drag()) {
        <span class="close-target" [class.hot]="overClose()" aria-hidden="true">
          <mat-icon>close</mat-icon>
        </span>
      }
    }
    @if (growing(); as g) {
      <span
        class="grow"
        [style.--x.px]="g.x"
        [style.--y.px]="g.y"
        (animationend)="grown()"
        aria-hidden="true"
      ></span>
    }
  `,
  styles: `
    :host {
      --bubble-bottom-gap: calc(70px + env(safe-area-inset-bottom) + 16px);
    }
    .bubble {
      position: fixed;
      z-index: 20;
      inset-inline-end: 16px;
      inline-size: 56px;
      block-size: 56px;
      padding: 0;
      border: none;
      border-radius: 50%;
      display: grid;
      place-items: center;
      background: var(--mat-sys-primary-container);
      color: var(--mat-sys-on-primary-container);
      box-shadow: var(--mat-sys-level3);
      cursor: pointer;
      touch-action: none;
      user-select: none;
      -webkit-user-select: none;
      -webkit-touch-callout: none;
      transition:
        inset-block-end 200ms ease,
        transform 150ms ease;
      animation: bubble-in 300ms cubic-bezier(0.2, 0.9, 0.3, 1.3);
    }
    .bubble.left {
      inset-inline-end: auto;
      inset-inline-start: 16px;
    }
    .bubble.dragging {
      inset-inline-end: auto;
      transition: none;
      transform: scale(1.08);
    }
    .bubble:active:not(.dragging) {
      transform: scale(0.94);
    }
    .bubble app-avatar {
      pointer-events: none;
    }
    .bubble mat-icon {
      font-size: 28px;
      inline-size: 28px;
      block-size: 28px;
    }
    .badge {
      position: absolute;
      inset-block-start: -2px;
      inset-inline-end: -2px;
      min-inline-size: 20px;
      block-size: 20px;
      padding-inline: 5px;
      box-sizing: border-box;
      border-radius: 10px;
      background: var(--mat-sys-error);
      color: var(--mat-sys-on-error);
      font: var(--mat-sys-label-small);
      font-weight: 700;
      line-height: 20px;
      text-align: center;
      box-shadow: 0 0 0 2px var(--mat-sys-surface);
    }
    .close-target {
      position: fixed;
      z-index: 19;
      inset-inline-start: 50%;
      inset-block-end: var(--bubble-bottom-gap);
      inline-size: 56px;
      block-size: 56px;
      margin-inline-start: -28px;
      border-radius: 50%;
      display: grid;
      place-items: center;
      background: var(--mat-sys-inverse-surface);
      color: var(--mat-sys-inverse-on-surface);
      opacity: 0.85;
      transition: transform 150ms ease;
      animation: bubble-in 200ms ease;
    }
    .close-target.hot {
      transform: scale(1.25);
      background: var(--mat-sys-error);
      color: var(--mat-sys-on-error);
    }
    .grow {
      position: fixed;
      inset: 0;
      z-index: 30;
      background: var(--mat-sys-surface);
      clip-path: circle(28px at var(--x) var(--y));
      animation: grow 260ms ease-in forwards;
    }
    @keyframes grow {
      to {
        clip-path: circle(150vmax at var(--x) var(--y));
      }
    }
    @keyframes bubble-in {
      from {
        transform: scale(0);
      }
    }
    @media (min-width: 840px) {
      :host {
        --bubble-bottom-gap: 24px;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .bubble,
      .close-target {
        animation: none;
        transition: none;
      }
    }
  `,
})
export class ChatBubble {
  private readonly router = inject(Router);
  private readonly chat = inject(ChatService);

  private readonly url = toSignal(
    this.router.events.pipe(
      filter((e): e is NavigationEnd => e instanceof NavigationEnd),
      map((e) => e.urlAfterRedirects),
    ),
    { initialValue: this.router.url },
  );
  /** Hidden by dropping it on the ×: back the next time the app opens (kept in memory only). */
  private readonly closed = signal(false);
  protected readonly visible = computed(
    () => !this.closed() && !this.growing() && !/^\/chat(\/|\?|$)/.test(this.url()),
  );
  protected readonly general = computed(
    () => this.chat.channels()?.find((c) => c.slug === 'general') ?? null,
  );
  protected readonly unread = computed(() => this.chat.unreadTotal());
  protected readonly label = computed(() => {
    const n = this.unread();
    return n ? `Open General chat, ${n} unread` : 'Open General chat';
  });

  protected readonly pos = signal<Position>(readPosition());
  /** Where the bubble's top-left corner is while it's being dragged. */
  protected readonly drag = signal<{ x: number; y: number } | null>(null);
  protected readonly overClose = signal(false);
  protected readonly growing = signal<{ x: number; y: number } | null>(null);

  private start: { x: number; y: number; left: number; top: number; id: number } | null = null;

  protected down(e: PointerEvent): void {
    if (e.button !== 0) return;
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    this.start = { x: e.clientX, y: e.clientY, left: r.left, top: r.top, id: e.pointerId };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }

  protected move(e: PointerEvent): void {
    const s = this.start;
    if (!s || e.pointerId !== s.id) return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (!this.drag() && Math.hypot(dx, dy) < DRAG_START) return;
    const x = clamp(s.left + dx, 4, innerWidth - SIZE - 4);
    const y = clamp(s.top + dy, 4, innerHeight - SIZE - 4);
    this.drag.set({ x, y });
    this.overClose.set(this.nearClose(x, y));
  }

  protected up(e: PointerEvent): void {
    const s = this.start;
    this.start = null;
    if (!s || e.pointerId !== s.id) return;
    const d = this.drag();
    if (!d) {
      this.open();
      return;
    }
    this.drag.set(null);
    if (this.overClose()) {
      this.overClose.set(false);
      this.closed.set(true);
      return;
    }
    const next: Position = {
      side: d.x + SIZE / 2 < innerWidth / 2 ? 'left' : 'right',
      bottom: Math.round(innerHeight - d.y - SIZE),
    };
    this.pos.set(next);
    try {
      localStorage.setItem(POSITION_KEY, JSON.stringify(next));
    } catch {
      // Not saved: it goes back to the corner next time.
    }
  }

  protected cancel(): void {
    this.start = null;
    this.drag.set(null);
    this.overClose.set(false);
  }

  protected open(): void {
    const el = document.querySelector('app-chat-bubble .bubble');
    const r = el?.getBoundingClientRect();
    if (!r || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      void this.router.navigate(['/chat', 'general']);
      return;
    }
    this.growing.set({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
  }

  protected async grown(): Promise<void> {
    await this.router.navigate(['/chat', 'general']);
    this.growing.set(null);
  }

  /** The × sits at the bottom centre, as high as the bubble's default spot. */
  private nearClose(x: number, y: number): boolean {
    const target = document.querySelector('app-chat-bubble .close-target');
    const r = target?.getBoundingClientRect();
    if (!r) return false;
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    return Math.hypot(x + SIZE / 2 - cx, y + SIZE / 2 - cy) < CLOSE_RADIUS;
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(Math.max(v, min), Math.max(min, max));
}

function readPosition(): Position {
  const fallback: Position = { side: 'right', bottom: defaultBottom() };
  try {
    const raw = JSON.parse(localStorage.getItem(POSITION_KEY) ?? 'null') as Position | null;
    if (!raw || (raw.side !== 'left' && raw.side !== 'right') || typeof raw.bottom !== 'number')
      return fallback;
    // Keep it on screen if the window got smaller.
    return { side: raw.side, bottom: clamp(raw.bottom, 4, innerHeight - SIZE - 4) };
  } catch {
    return fallback;
  }
}

/** Above the bottom bar on phones; near the corner on wide screens. */
function defaultBottom(): number {
  return innerWidth >= 840 ? 24 : 70 + 16 + safeAreaBottom();
}

function safeAreaBottom(): number {
  const probe = document.createElement('div');
  probe.style.cssText =
    'position:fixed;visibility:hidden;padding-bottom:env(safe-area-inset-bottom)';
  document.body.appendChild(probe);
  const v = parseFloat(getComputedStyle(probe).paddingBottom) || 0;
  probe.remove();
  return v;
}
