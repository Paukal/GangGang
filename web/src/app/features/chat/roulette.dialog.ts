import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';

export interface RouletteData {
  won: boolean;
  amount: number;
  /** The right answer: 1 = red, 2 = black. The ball lands on that colour. */
  landOn: 1 | 2;
  red: string;
  black: string;
}

const POCKETS = 18;
const STEP = 360 / POCKETS;
const SPIN_MS = 3200;
const RESULT_MS = 2400;

interface Pocket {
  path: string;
  red: boolean;
}

/** Pocket wedges around the centre (100,100), pocket 0 centred at the top. */
function pockets(): Pocket[] {
  const out: Pocket[] = [];
  const pt = (deg: number, r: number) => {
    const a = ((deg - 90) * Math.PI) / 180;
    return `${(100 + r * Math.cos(a)).toFixed(2)} ${(100 + r * Math.sin(a)).toFixed(2)}`;
  };
  for (let i = 0; i < POCKETS; i++) {
    const a0 = i * STEP - STEP / 2;
    const a1 = a0 + STEP;
    out.push({
      path: `M ${pt(a0, 54)} L ${pt(a0, 88)} A 88 88 0 0 1 ${pt(a1, 88)} L ${pt(a1, 54)} A 54 54 0 0 0 ${pt(a0, 54)} Z`,
      red: i % 2 === 0,
    });
  }
  return out;
}

/** A roulette wheel that spins after a bet and lands on the right answer's colour. */
@Component({
  selector: 'app-roulette',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(click)': 'tap()' },
  template: `
    <div class="legend" aria-hidden="true">
      <span class="tag red">{{ data.red }}</span>
      <span class="tag black">{{ data.black }}</span>
    </div>
    <svg class="wheel" viewBox="0 0 200 200" aria-hidden="true">
      <circle cx="100" cy="100" r="98" class="rim" />
      <g #wheel class="spin">
        @for (p of pockets; track $index) {
          <path [attr.d]="p.path" [class.red]="p.red" [class.black]="!p.red" />
        }
        <circle cx="100" cy="100" r="54" class="wheel-centre" />
        @for (p of pockets; track $index) {
          <line
            x1="100"
            y1="46"
            x2="100"
            y2="12"
            class="fret"
            [attr.transform]="'rotate(' + ($index * step + step / 2) + ' 100 100)'"
          />
        }
        <circle cx="100" cy="100" r="16" class="cap" />
      </g>
      <g #ballPath class="spin">
        <circle #ball cx="100" cy="100" r="5.5" class="ball" />
      </g>
    </svg>
    @if (done()) {
      <div class="result" [class.won]="data.won" [class.lost]="!data.won" role="status">
        <span class="big">{{ data.won ? 'You won' : 'You lost' }}</span>
        <span class="pts">{{ data.won ? '+' : '−' }}{{ data.amount }}</span>
      </div>
      @if (data.won) {
        <div class="confetti" aria-hidden="true">
          @for (c of confetti; track $index) {
            <span [style.--x]="c.x" [style.--d]="c.d" [style.--r]="c.r">{{ c.e }}</span>
          }
        </div>
      }
    } @else {
      <p class="sr-only" role="status">Spinning…</p>
    }
    <p class="hint">{{ done() ? 'Tap to see the photo' : 'Tap to skip' }}</p>
  `,
  styles: `
    :host {
      position: relative;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 20px;
      block-size: 100%;
      padding: 24px;
      box-sizing: border-box;
      cursor: pointer;
      user-select: none;
      overflow: hidden;
    }
    .legend {
      display: flex;
      gap: 10px;
      max-inline-size: 100%;
    }
    .tag {
      max-inline-size: 40vw;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      padding: 6px 14px;
      border-radius: 16px;
      font: var(--mat-sys-label-large);
      color: #fff;
    }
    .tag.red {
      background: #c62828;
    }
    .tag.black {
      background: #212121;
      outline: 1px solid rgb(255 255 255 / 40%);
    }
    .wheel {
      inline-size: min(78vw, 360px);
      block-size: auto;
      filter: drop-shadow(0 8px 24px rgb(0 0 0 / 50%));
    }
    .spin {
      transform-origin: 100px 100px;
    }
    .rim {
      fill: #5d3a1a;
      stroke: #c9a227;
      stroke-width: 3;
    }
    path.red {
      fill: #c62828;
    }
    path.black {
      fill: #212121;
    }
    .wheel-centre {
      fill: #6d4520;
    }
    .fret {
      stroke: #c9a227;
      stroke-width: 1;
    }
    .cap {
      fill: #c9a227;
    }
    .ball {
      fill: #fafafa;
      stroke: #9e9e9e;
      stroke-width: 0.8;
    }
    .result {
      position: absolute;
      inset: 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 4px;
      pointer-events: none;
      text-shadow: 0 2px 16px rgb(0 0 0 / 80%);
      animation: gg-roulette-pop 450ms cubic-bezier(0.2, 1.4, 0.4, 1) both;
    }
    .result.lost {
      animation:
        gg-roulette-pop 300ms ease-out both,
        gg-roulette-shake 420ms 300ms ease-in-out;
    }
    .big {
      font: var(--mat-sys-display-medium);
      font-weight: 700;
      color: #fff;
    }
    .pts {
      font: var(--mat-sys-display-small);
      font-weight: 700;
    }
    .won .pts {
      color: #69f0ae;
    }
    .lost .pts {
      color: #ff8a80;
    }
    .confetti span {
      position: absolute;
      inset-block-start: 45%;
      inset-inline-start: 50%;
      font-size: 28px;
      pointer-events: none;
      animation: gg-roulette-burst 1400ms var(--d) ease-out both;
    }
    .hint {
      margin: 0;
      font: var(--mat-sys-body-medium);
      color: rgb(255 255 255 / 75%);
    }
    .sr-only {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
    @keyframes gg-roulette-pop {
      from {
        opacity: 0;
        transform: scale(0.4);
      }
      to {
        opacity: 1;
        transform: scale(1);
      }
    }
    @keyframes gg-roulette-shake {
      0%,
      100% {
        translate: 0;
      }
      20%,
      60% {
        translate: -12px;
      }
      40%,
      80% {
        translate: 12px;
      }
    }
    @keyframes gg-roulette-burst {
      from {
        opacity: 1;
        transform: translate(-50%, 0) rotate(0);
      }
      to {
        opacity: 0;
        transform: translate(calc(-50% + var(--x)), -42vh) rotate(var(--r));
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .result,
      .result.lost,
      .confetti span {
        animation: none;
      }
    }
  `,
})
export class RouletteDialog {
  protected readonly data = inject<RouletteData>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<RouletteDialog>);
  private readonly destroyRef = inject(DestroyRef);
  private readonly wheel = viewChild.required<ElementRef<SVGGElement>>('wheel');
  private readonly ballPath = viewChild.required<ElementRef<SVGGElement>>('ballPath');
  private readonly ball = viewChild.required<ElementRef<SVGCircleElement>>('ball');

  protected readonly pockets = pockets();
  protected readonly step = STEP;
  protected readonly done = signal(false);
  protected readonly confetti = Array.from({ length: 14 }, (_, i) => ({
    e: ['🎉', '✨', '🪙', '🎊'][i % 4],
    x: `${Math.round((Math.random() - 0.5) * 80)}vw`,
    d: `${Math.round(Math.random() * 250)}ms`,
    r: `${Math.round((Math.random() - 0.5) * 720)}deg`,
  }));

  private anims: Animation[] = [];
  private closeTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    afterNextRender(() => this.spin());
    this.destroyRef.onDestroy(() => {
      clearTimeout(this.closeTimer);
      this.anims.forEach((a) => a.cancel());
    });
  }

  protected tap(): void {
    if (this.done()) this.ref.close();
    else this.anims.forEach((a) => a.finish());
  }

  private spin(): void {
    // A random pocket of the right colour ends up at the top, where the ball stops.
    const wanted = this.data.landOn === 1 ? 0 : 1;
    const target = wanted + 2 * Math.floor(Math.random() * (POCKETS / 2));
    const wheelTurn = 360 * 4 + (360 - target * STEP);
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const ms = reduce ? 0 : SPIN_MS;
    const ease = 'cubic-bezier(0.12, 0.6, 0.2, 1)';

    const wheel = this.wheel().nativeElement.animate(
      [{ transform: 'rotate(0deg)' }, { transform: `rotate(${wheelTurn}deg)` }],
      { duration: ms, easing: ease, fill: 'forwards' },
    );
    const ballPath = this.ballPath().nativeElement.animate(
      [{ transform: 'rotate(0deg)' }, { transform: `rotate(${-360 * 6}deg)` }],
      { duration: ms, easing: ease, fill: 'forwards' },
    );
    // The ball rides the outer track, then drops into the pocket near the end (with a bounce).
    const ball = this.ball().nativeElement.animate(
      [
        { transform: 'translateY(-93px)' },
        { transform: 'translateY(-93px)', offset: 0.62 },
        { transform: 'translateY(-66px)', offset: 0.8 },
        { transform: 'translateY(-76px)', offset: 0.88 },
        { transform: 'translateY(-71px)' },
      ],
      { duration: ms, easing: 'ease-out', fill: 'forwards' },
    );
    this.anims = [wheel, ballPath, ball];
    void wheel.finished.then(
      () => this.land(),
      () => undefined,
    );
  }

  private land(): void {
    if (this.done()) return;
    this.done.set(true);
    try {
      navigator.vibrate?.(this.data.won ? [30, 50, 30] : 120);
    } catch {
      // Vibration isn't available everywhere.
    }
    this.closeTimer = setTimeout(() => this.ref.close(), RESULT_MS);
  }
}
