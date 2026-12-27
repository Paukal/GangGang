import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  untracked,
  signal,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, NavigationStart, Router } from '@angular/router';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { filter, map } from 'rxjs';
import { ChannelPage } from '../../features/chat/channel.page';
import { ChatService } from '../../features/chat/chat.service';
import { Avatar } from '../../shared/ui/avatar';
import { ClubEmojiService } from '../../features/emoji/club-emoji.service';
import { isEncryptedText } from '../../features/chat/encrypted-text';
import { ClubService } from '../club.service';

const POSITION_KEY = 'gg-chat-bubble';
const SIZE = 56;
/** Moves under this many pixels count as a tap, not a drag. */
const DRAG_START = 8;
/** Dropped this close to the × (centre to centre): hidden. */
const CLOSE_RADIUS = 60;
/** Marks the history entry pushed while General is open on top, so Back closes it. */
const HISTORY_FLAG = 'ggChatBubble';

interface Position {
  side: 'left' | 'right';
  /** Distance of the bubble's bottom edge from the bottom of the screen. */
  bottom: number;
}

type Panel = 'closed' | 'opening' | 'open' | 'closing';

/**
 * A floating General chat bubble (bottom right) with the unread count, on every page but Chat.
 * Tap: General grows out of it on top of the current page, which stays exactly as it was (scroll,
 * half-filled forms); Back or the arrow shrinks it into the bubble again. Drag it anywhere (it snaps
 * to the nearest side). Dropped on the × it hides, and a small tab on the screen edge
 * brings it back; it's always back the next time the app opens.
 */
@Component({
  selector: 'app-chat-bubble',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIconModule, MatProgressSpinnerModule, Avatar, ChannelPage],
  host: { '(document:keydown.escape)': 'escape()' },
  template: `
    @if (showBubble()) {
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
        (pointercancel)="cancelDrag()"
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
      @if (toast(); as t) {
        @if (!drag()) {
          <button
            type="button"
            class="toast"
            [class.left]="pos().side === 'left'"
            [style.inset-block-end.px]="pos().bottom + 6"
            (click)="openFromToast()"
            [attr.aria-label]="'New in General: ' + t.text"
          >
            <span class="toast-text">
              @for (p of clubEmoji.parts(t.text); track $index) {
                @if (p.url) {
                  <img class="toast-emoji" [src]="p.url" [alt]="p.text" draggable="false" />
                } @else {
                  {{ p.text }}
                }
              }
            </span>
          </button>
        }
      }
      @if (drag()) {
        <span class="close-target" [class.hot]="overClose()" aria-hidden="true">
          <mat-icon>close</mat-icon>
        </span>
      }
    } @else if (showPeek()) {
      <button
        type="button"
        class="peek"
        [class.left]="pos().side === 'left'"
        [style.inset-block-end.px]="pos().bottom + 4"
        [attr.aria-label]="
          unread() ? 'Show the chat bubble, unread in General' : 'Show the chat bubble'
        "
        (pointerup)="hidden.set(false)"
        (keydown.enter)="hidden.set(false)"
        (keydown.space)="hidden.set(false)"
      >
        @if (unread()) {
          <span class="peek-dot" aria-hidden="true"></span>
        }
      </button>
    }

    @if (panel() !== 'closed') {
      <section
        class="panel"
        [class.opening]="panel() === 'opening'"
        [class.closing]="panel() === 'closing'"
        [style.--x.px]="origin().x"
        [style.--y.px]="origin().y"
        role="dialog"
        aria-label="General chat"
        (animationend)="animated($event)"
      >
        <div class="panel-inner">
          @defer (on immediate) {
            <app-channel-page slug="general" [overlay]="true" (closed)="close()" />
          } @loading (minimum 0ms) {
            <div class="loading"><mat-spinner diameter="32" /></div>
          }
        </div>
      </section>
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
      animation: pop-in 300ms cubic-bezier(0.2, 0.9, 0.3, 1.3);
    }
    .toast {
      position: fixed;
      z-index: 20;
      inset-inline-end: 84px;
      max-inline-size: min(280px, calc(100vw - 110px));
      padding: 10px 14px;
      border: none;
      border-radius: 20px 20px 6px 20px;
      background: var(--mat-sys-surface-container-highest);
      color: var(--mat-sys-on-surface);
      font: var(--mat-sys-body-medium);
      text-align: start;
      box-shadow: var(--mat-sys-level3);
      cursor: pointer;
      transform-origin: right bottom;
      animation: toast-in 260ms cubic-bezier(0.2, 0.9, 0.3, 1.2);
    }
    .toast.left {
      inset-inline-end: auto;
      inset-inline-start: 84px;
      border-radius: 20px 20px 20px 6px;
      transform-origin: left bottom;
    }
    .toast-text {
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
      overflow-wrap: anywhere;
    }
    .toast-emoji {
      inline-size: 1.25em;
      block-size: 1.25em;
      object-fit: contain;
      vertical-align: -0.25em;
    }
    @keyframes toast-in {
      from {
        opacity: 0;
        transform: scale(0.4) translateX(20px);
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .toast {
        animation: none;
      }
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
      animation: pop-in 200ms ease;
    }
    .close-target.hot {
      transform: scale(1.25);
      background: var(--mat-sys-error);
      color: var(--mat-sys-on-error);
    }
    /* Thin tab on the screen edge where the bubble was: tap (or pull) it to get the bubble back. */
    .peek {
      position: fixed;
      z-index: 20;
      inset-inline-end: 0;
      inline-size: 14px;
      block-size: 48px;
      padding: 0;
      border: none;
      border-start-start-radius: 24px;
      border-end-start-radius: 24px;
      background: var(--mat-sys-primary-container);
      box-shadow: var(--mat-sys-level2);
      opacity: 0.9;
      cursor: pointer;
      touch-action: none;
      animation: peek-in 250ms ease;
    }
    .peek.left {
      inset-inline-end: auto;
      inset-inline-start: 0;
      border-radius: 0 24px 24px 0;
    }
    /* A bigger invisible touch area than the visible sliver. */
    .peek::before {
      content: '';
      position: absolute;
      inset: -8px -6px -8px -18px;
    }
    .peek.left::before {
      inset: -8px -18px -8px -6px;
    }
    .peek-dot {
      position: absolute;
      inset-block-start: 6px;
      inset-inline-start: 3px;
      inline-size: 8px;
      block-size: 8px;
      border-radius: 50%;
      background: var(--mat-sys-error);
    }
    /* General on top of the current page (which stays as it was underneath). */
    .panel {
      position: fixed;
      inset: 0;
      z-index: 25;
      box-sizing: border-box;
      padding: 16px;
      padding-block-start: calc(12px + env(safe-area-inset-top));
      background: var(--mat-sys-surface);
      overflow: hidden;
      overscroll-behavior: contain;
      /* The chat sizes itself to the screen minus this. */
      --app-chrome-block-size: calc(env(safe-area-inset-top) + 28px);
    }
    .panel.opening {
      animation: grow 260ms ease-in;
    }
    .panel.closing {
      animation: shrink 220ms ease-out forwards;
    }
    .panel-inner {
      max-inline-size: 960px;
      margin-inline: auto;
    }
    .loading {
      display: grid;
      place-items: center;
      block-size: 60dvh;
    }
    @keyframes grow {
      from {
        clip-path: circle(28px at var(--x) var(--y));
      }
      to {
        clip-path: circle(150vmax at var(--x) var(--y));
      }
    }
    @keyframes shrink {
      from {
        clip-path: circle(150vmax at var(--x) var(--y));
      }
      to {
        clip-path: circle(28px at var(--x) var(--y));
        opacity: 0.6;
      }
    }
    @keyframes pop-in {
      from {
        transform: scale(0);
      }
    }
    @keyframes peek-in {
      from {
        transform: translateX(100%);
      }
    }
    @media (min-width: 840px) {
      :host {
        --bubble-bottom-gap: 24px;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .bubble,
      .close-target,
      .peek,
      .panel {
        animation: none !important;
        transition: none;
      }
    }
  `,
})
export class ChatBubble {
  private readonly router = inject(Router);
  private readonly chat = inject(ChatService);
  private readonly club = inject(ClubService);
  protected readonly clubEmoji = inject(ClubEmojiService);

  private readonly url = toSignal(
    this.router.events.pipe(
      filter((e): e is NavigationEnd => e instanceof NavigationEnd),
      map((e) => e.urlAfterRedirects),
    ),
    { initialValue: this.router.url },
  );
  private readonly onChatPage = computed(() => /^\/chat(\/|\?|$)/.test(this.url()));

  /** Dropped on the ×: hidden until the edge tab is tapped or the app opens again (memory only). */
  protected readonly hidden = signal(false);
  protected readonly panel = signal<Panel>('closed');
  /** Centre of the bubble: the chat grows out of it and shrinks back into it. */
  protected readonly origin = signal({ x: 0, y: 0 });

  protected readonly showBubble = computed(
    () => !this.hidden() && this.panel() === 'closed' && !this.onChatPage(),
  );
  protected readonly showPeek = computed(
    () => this.hidden() && this.panel() === 'closed' && !this.onChatPage(),
  );
  protected readonly general = computed(
    () => this.chat.channels()?.find((c) => c.slug === 'general') ?? null,
  );
  /** General's unread messages only (other chats count on the Chat tab). */
  protected readonly unread = computed(() => this.general()?.unread ?? 0);
  protected readonly label = computed(() => {
    const n = this.unread();
    return n ? `Open General chat, ${n} unread` : 'Open General chat';
  });

  protected readonly pos = signal<Position>(readPosition());
  /** Where the bubble's top-left corner is while it's being dragged. */
  protected readonly drag = signal<{ x: number; y: number } | null>(null);
  protected readonly overClose = signal(false);

  private start: { x: number; y: number; left: number; top: number; id: number } | null = null;
  /** The page's scroll position when the chat opened: put back when it closes. */
  private savedScroll: number | null = null;

  /** A new General message peeking out of the bubble for a few seconds (like Messenger). */
  protected readonly toast = signal<{ text: string; at: string } | null>(null);
  private toastTimer: ReturnType<typeof setTimeout> | undefined;
  private lastSeenAt: string | null = null;

  constructor() {
    // New message in General from someone else, while the bubble is on screen: show its text.
    effect(() => {
      const g = this.general();
      const m = g?.last_message;
      if (!m) return;
      const first = this.lastSeenAt === null;
      if (!first && m.created_at <= this.lastSeenAt!) return;
      this.lastSeenAt = m.created_at;
      if (first || g.muted || m.deleted || m.kind !== 'user') return;
      if (m.sender_id && m.sender_id === this.club.membership()?.user_id) return;
      if (!untracked(() => this.showBubble())) return;
      const text = isEncryptedText(m.body)
        ? 'Encrypted text'
        : m.media === 'gift'
          ? '🎁 Surprise'
          : m.media === 'location'
            ? '📍 Location'
            : m.media === 'audio'
              ? '🎤 Voice message'
              : m.body || (m.media === 'video' ? '🎥 Video' : '📷 Photo');
      this.toast.set({ text: `${m.sender_first_name ?? 'Someone'}: ${text}`, at: m.created_at });
      clearTimeout(this.toastTimer);
      this.toastTimer = setTimeout(() => this.toast.set(null), 5000);
    });
    // The bubble goes away (chat page, hidden, opened): so does the preview.
    effect(() => {
      if (!this.showBubble() || this.panel() !== 'closed') this.toast.set(null);
    });

    // The page underneath keeps its scroll position but doesn't scroll while the chat is open.
    effect(() => {
      document.documentElement.style.overflow = this.panel() === 'closed' ? '' : 'hidden';
    });

    // Back (phone button, gesture or browser) closes the chat; coming back to that entry (say,
    // from a profile opened in the chat) opens it again.
    const onPop = () => {
      const flagged = !!(history.state as Record<string, unknown> | null)?.[HISTORY_FLAG];
      if (flagged && this.panel() === 'closed') this.show(false);
      else if (!flagged && this.panel() !== 'closed') this.hide();
    };
    addEventListener('popstate', onPop);

    // Going somewhere else from the chat (a profile, an event): the chat steps aside at once.
    const nav = this.router.events
      .pipe(filter((e): e is NavigationStart => e instanceof NavigationStart))
      .subscribe((e) => {
        if (e.navigationTrigger !== 'popstate' && this.panel() !== 'closed') {
          this.savedScroll = null;
          this.panel.set('closed');
        }
      });

    inject(DestroyRef).onDestroy(() => {
      removeEventListener('popstate', onPop);
      nav.unsubscribe();
      document.documentElement.style.overflow = '';
    });
  }

  // ------------------------------------------------------------- open and close

  protected openFromToast(): void {
    this.toast.set(null);
    this.open();
  }

  protected open(): void {
    if (this.panel() !== 'closed') return;
    this.show(true);
  }

  /** The chat's back arrow. */
  protected close(): void {
    const flagged = !!(history.state as Record<string, unknown> | null)?.[HISTORY_FLAG];
    // Undo our own history entry; the popstate that follows closes the chat.
    if (flagged) history.back();
    else this.hide();
  }

  protected escape(): void {
    // Escape inside a dialog opened from the chat closes that dialog, not the chat.
    if (this.panel() === 'open' && !document.querySelector('.cdk-overlay-pane')) this.close();
  }

  protected animated(e: AnimationEvent): void {
    if (e.target !== e.currentTarget) return;
    if (this.panel() === 'opening') this.panel.set('open');
    else if (this.panel() === 'closing') this.closed();
  }

  private show(pushHistory: boolean): void {
    this.origin.set(this.bubbleCentre());
    this.savedScroll = scrollY;
    if (pushHistory) {
      const state = (history.state as Record<string, unknown> | null) ?? {};
      history.pushState({ ...state, [HISTORY_FLAG]: true }, '');
    }
    this.panel.set(reducedMotion() ? 'open' : 'opening');
  }

  private hide(): void {
    this.origin.set(this.bubbleCentre());
    if (reducedMotion() || this.panel() === 'opening') this.closed();
    else this.panel.set('closing');
  }

  /** Gone: the page underneath is back where it was. */
  private closed(): void {
    this.panel.set('closed');
    const y = this.savedScroll;
    this.savedScroll = null;
    if (y === null) return;
    // After the page can scroll again (and after anything else reacting to Back).
    requestAnimationFrame(() => requestAnimationFrame(() => scrollTo({ top: y })));
  }

  private bubbleCentre(): { x: number; y: number } {
    const p = this.pos();
    const x = p.side === 'left' ? 16 + SIZE / 2 : innerWidth - 16 - SIZE / 2;
    return { x, y: innerHeight - p.bottom - SIZE / 2 };
  }

  // ------------------------------------------------------------- dragging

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
      this.hidden.set(true);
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

  protected cancelDrag(): void {
    this.start = null;
    this.drag.set(null);
    this.overClose.set(false);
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

function reducedMotion(): boolean {
  return matchMedia('(prefers-reduced-motion: reduce)').matches;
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
