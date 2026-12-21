import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { ClubService } from '../../core/club.service';
import { ClubEmojiService } from '../emoji/club-emoji.service';

/** Drunk-o-meter levels: label and a fallback emoji when the club has no club emoji yet. */
const LEVELS: { from: number; label: string; emoji: string }[] = [
  { from: 0, label: 'Sober as a judge', emoji: '🥤' },
  { from: 10, label: 'Tipsy', emoji: '🙂' },
  { from: 30, label: 'Buzzing', emoji: '😊' },
  { from: 50, label: 'Properly drunk', emoji: '🥴' },
  { from: 70, label: 'Wasted', emoji: '🤪' },
  { from: 90, label: 'Send help', emoji: '🫠' },
];

/** Hype meter levels. */
const HYPE_LEVELS: { from: number; label: string; emoji: string }[] = [
  { from: 0, label: 'Meh', emoji: '😐' },
  { from: 10, label: 'Warming up', emoji: '🙂' },
  { from: 30, label: 'Getting into it', emoji: '😄' },
  { from: 50, label: 'Hyped', emoji: '🤩' },
  { from: 70, label: "Let's gooo", emoji: '🔥' },
  { from: 90, label: 'Absolutely unhinged', emoji: '🚀' },
];

export type MeterKind = 'drunk' | 'hype';

function level(kind: MeterKind, value: number) {
  return [...(kind === 'hype' ? HYPE_LEVELS : LEVELS)].reverse().find((l) => value >= l.from)!;
}

export function drunkLabel(value: number): string {
  return level('drunk', value).label;
}

/**
 * The drunk-o-meter (or hype meter): a 0–100% bar with a funny label and a club emoji as the
 * indicator, picked at random once when the status is posted (a surprise). While posting it
 * shows 🎁.
 */
@Component({
  selector: 'app-drunk-meter',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="head">
      @if (emoji().url; as url) {
        <img class="emoji gg-pop" [src]="url" [alt]="emoji().name" draggable="false" />
      } @else {
        <span class="emoji gg-pop" aria-hidden="true">{{ emoji().name }}</span>
      }
      <span class="text">
        <span class="title">{{ title() }}</span>
        <strong>{{ value() }}% · {{ label() }}</strong>
      </span>
    </div>
    <div
      class="bar"
      role="meter"
      [attr.aria-label]="title()"
      aria-valuemin="0"
      aria-valuemax="100"
      [attr.aria-valuenow]="value()"
      [attr.aria-valuetext]="value() + '%, ' + label()"
    >
      <span [style.inline-size.%]="value()"></span>
    </div>
  `,
  styles: `
    :host {
      display: grid;
      gap: 6px;
    }
    .head {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .emoji {
      flex: none;
      inline-size: 44px;
      block-size: 44px;
      object-fit: contain;
      font-size: 36px;
      line-height: 44px;
      text-align: center;
    }
    .text {
      display: flex;
      flex-direction: column;
      min-inline-size: 0;
    }
    .title {
      font: var(--mat-sys-label-small);
      opacity: 0.85;
    }
    strong {
      font: var(--mat-sys-title-medium);
    }
    .bar {
      block-size: 10px;
      border-radius: 5px;
      overflow: hidden;
      background: color-mix(in srgb, currentColor 25%, transparent);
      span {
        display: block;
        block-size: 100%;
        border-radius: inherit;
        background: linear-gradient(
          90deg,
          var(--mat-sys-primary),
          var(--mat-sys-tertiary),
          var(--mat-sys-error)
        );
        transition: inline-size 300ms ease;
      }
    }
  `,
})
export class DrunkMeter {
  private readonly emojis = inject(ClubEmojiService);
  readonly value = input.required<number>();
  readonly kind = input<MeterKind>('drunk');
  protected readonly title = computed(() =>
    this.kind() === 'hype' ? 'Hype meter' : 'Drunk-o-meter',
  );
  /** The club emoji picked when posting (":name:"); null = a plain emoji for the level. */
  readonly emojiCode = input<string | null>(null);
  /** Posting preview: the emoji is still a surprise. */
  readonly surprise = input(false);

  protected readonly label = computed(() => level(this.kind(), this.value()).label);
  protected readonly emoji = computed((): { name: string; url: string | null } => {
    if (this.surprise()) return { name: '🎁', url: null };
    const code = this.emojiCode();
    const url = code ? this.emojis.urlOf(code) : null;
    if (code && url) return { name: code, url };
    return { name: level(this.kind(), this.value()).emoji, url: null };
  });

  constructor() {
    const clubId = inject(ClubService).clubId();
    if (clubId) void this.emojis.load(clubId);
  }
}
