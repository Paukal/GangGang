import {
  ChangeDetectionStrategy,
  Component,
  OnDestroy,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { ChatData } from './chat.data';

/** The one voice message playing right now (starting another pauses it). */
let playing: HTMLAudioElement | null = null;

/** Playback speeds; the choice is remembered on this device. */
const RATES = [1, 1.5, 2];
const RATE_KEY = 'gg-voice-rate';
function savedRate(): number {
  const r = Number(localStorage.getItem(RATE_KEY));
  return RATES.includes(r) ? r : 1;
}

function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** A voice message: play/pause, a waveform that fills as it plays, and the time. */
@Component({
  selector: 'app-voice-note',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIconModule],
  template: `
    <button
      type="button"
      class="play"
      (click)="toggle()"
      [disabled]="!path() && !localUrl()"
      [attr.aria-label]="isPlaying() ? 'Pause voice message' : 'Play voice message'"
    >
      <mat-icon>
        {{ loading() ? 'hourglass_empty' : isPlaying() ? 'pause' : 'play_arrow' }}
      </mat-icon>
    </button>
    <span class="wave" aria-hidden="true" (click)="seek($event)">
      @for (h of bars(); track $index) {
        <span class="bar" [class.done]="$index / bars().length < progress()" [style.--h]="h"></span>
      }
    </span>
    <span class="side">
      <span class="time">
        @if (unplayed()) {
          <span class="dot" aria-label="Not played yet"></span>
        }
        {{ time() }}
      </span>
      @if (isPlaying() || position()) {
        <button
          type="button"
          class="rate"
          (click)="nextRate()"
          [attr.aria-label]="'Speed ' + rate() + '×'"
        >
          {{ rate() }}×
        </button>
      } @else if (playedLabel()) {
        <span class="played">{{ playedLabel() }}</span>
      }
    </span>
  `,
  styles: `
    :host {
      display: flex;
      align-items: center;
      gap: 8px;
      inline-size: min(240px, 54vw);
      max-inline-size: 100%;
      padding-block: 2px;
    }
    .play {
      flex: none;
      display: grid;
      place-items: center;
      inline-size: 36px;
      block-size: 36px;
      padding: 0;
      border: none;
      border-radius: 50%;
      background: currentColor;
      cursor: pointer;
    }
    .play mat-icon {
      /* Icon in the bubble's own background colour, on a disc in its text colour. */
      color: var(--chat-voice-bg, var(--mat-sys-surface));
    }
    .play:disabled {
      opacity: 0.5;
    }
    .wave {
      flex: 1;
      min-inline-size: 0;
      overflow: hidden;
      display: flex;
      align-items: center;
      gap: 1px;
      block-size: 28px;
      cursor: pointer;
    }
    .bar {
      flex: 1;
      min-inline-size: 1px;
      block-size: calc(18% + var(--h) * 9%);
      border-radius: 2px;
      background: currentColor;
      opacity: 0.35;
    }
    .bar.done {
      opacity: 1;
    }
    .side {
      flex: none;
      display: grid;
      justify-items: end;
      gap: 2px;
    }
    .time {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font: var(--mat-sys-label-small);
      font-variant-numeric: tabular-nums;
    }
    .dot {
      inline-size: 8px;
      block-size: 8px;
      border-radius: 50%;
      background: var(--mat-sys-primary);
    }
    .rate {
      min-inline-size: 34px;
      padding: 1px 6px;
      border: 1px solid currentColor;
      border-radius: 10px;
      background: none;
      color: inherit;
      font: var(--mat-sys-label-small);
      cursor: pointer;
    }
    .played {
      font: var(--mat-sys-label-small);
      opacity: 0.75;
    }
  `,
})
export class VoiceNote implements OnDestroy {
  private readonly data = inject(ChatData);

  /** Stored recording (a signed link is fetched on first play). */
  readonly path = input<string | null>(null);
  /** A recording still sending (object URL). */
  readonly localUrl = input<string | null>(null);
  readonly duration = input(0);
  readonly peaks = input('');
  /** Someone else's message I haven't played: a dot. */
  readonly unplayed = input(false);
  /** My message: "Played" / "Played by 3". */
  readonly playedLabel = input<string | null>(null);
  /** First time it starts playing. */
  readonly played = output<void>();

  protected readonly rate = signal(savedRate());

  protected readonly isPlaying = signal(false);
  protected readonly loading = signal(false);
  protected readonly position = signal(0);
  protected readonly bars = computed(() => {
    const p = this.peaks();
    return p ? [...p].map(Number) : Array.from({ length: 30 }, () => 3);
  });
  protected readonly progress = computed(() =>
    this.duration() ? Math.min(1, this.position() / this.duration()) : 0,
  );
  protected readonly time = computed(() =>
    clock(this.isPlaying() || this.position() ? this.position() : this.duration()),
  );

  private audio: HTMLAudioElement | null = null;

  ngOnDestroy(): void {
    this.audio?.pause();
    if (playing === this.audio) playing = null;
    this.audio = null;
  }

  protected async toggle(): Promise<void> {
    if (this.isPlaying()) {
      this.audio?.pause();
      return;
    }
    const audio = await this.load();
    if (!audio) return;
    if (playing && playing !== audio) playing.pause();
    playing = audio;
    audio.playbackRate = this.rate();
    try {
      await audio.play();
      if (this.audio === audio && this.unplayed()) this.played.emit();
    } catch {
      this.isPlaying.set(false);
    }
  }

  protected nextRate(): void {
    const next = RATES[(RATES.indexOf(this.rate()) + 1) % RATES.length];
    this.rate.set(next);
    localStorage.setItem(RATE_KEY, String(next));
    if (this.audio) this.audio.playbackRate = next;
  }

  protected async seek(e: MouseEvent): Promise<void> {
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const at = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
    const audio = await this.load();
    if (!audio) return;
    audio.currentTime = at * (Number.isFinite(audio.duration) ? audio.duration : this.duration());
    this.position.set(audio.currentTime);
    if (!this.isPlaying()) void this.toggle();
  }

  private async load(): Promise<HTMLAudioElement | null> {
    if (this.audio) return this.audio;
    this.loading.set(true);
    try {
      const path = this.path();
      const url = this.localUrl() ?? (path ? await this.data.photoUrl(path) : null);
      if (!url) return null;
      const audio = new Audio(url);
      audio.preload = 'auto';
      audio.addEventListener('play', () => this.isPlaying.set(true));
      audio.addEventListener('pause', () => this.isPlaying.set(false));
      audio.addEventListener('timeupdate', () => this.position.set(audio.currentTime));
      audio.addEventListener('ended', () => {
        this.isPlaying.set(false);
        this.position.set(0);
      });
      this.audio = audio;
      return audio;
    } finally {
      this.loading.set(false);
    }
  }
}
