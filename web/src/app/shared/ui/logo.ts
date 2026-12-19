import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

/**
 * The GangGang logo (same art as icon-source/icon.svg). burn() plays a short burst of
 * flames, like the launch splash. Decorative: the link around it carries the label.
 */
@Component({
  selector: 'app-logo',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.burning]': 'burning()' },
  template: `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" class="logo" aria-hidden="true">
      <defs>
        <linearGradient id="l-bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#7c5fd6" />
          <stop offset="1" stop-color="#4a2c9f" />
        </linearGradient>
        <linearGradient id="l-flameOuter" x1="0" y1="1" x2="0" y2="0">
          <stop offset="0" stop-color="#ff3d1f" />
          <stop offset="0.55" stop-color="#ff7a1a" />
          <stop offset="1" stop-color="#ffb02e" stop-opacity="0.9" />
        </linearGradient>
        <linearGradient id="l-flameInner" x1="0" y1="1" x2="0" y2="0">
          <stop offset="0" stop-color="#ffd23f" />
          <stop offset="1" stop-color="#fff3b0" />
        </linearGradient>
        <radialGradient id="l-glow" cx="0.5" cy="0.62" r="0.5">
          <stop offset="0" stop-color="#ff8a2a" stop-opacity="0.45" />
          <stop offset="1" stop-color="#ff8a2a" stop-opacity="0" />
        </radialGradient>
        <path
          id="l-tongue"
          d="M0 0 C-46 -18 -52 -70 -22 -112 C-14 -124 -6 -142 -4 -166 C14 -140 40 -118 46 -78 C52 -40 34 -8 0 0 Z"
        />
        <path
          id="l-core"
          d="M0 0 C-24 -8 -28 -40 -12 -64 C-6 -74 -2 -84 0 -98 C10 -82 24 -66 26 -44 C28 -20 18 -4 0 0 Z"
        />
      </defs>
      <rect width="512" height="512" rx="112" fill="url(#l-bg)" />
      <g transform="translate(256 256)">
        <ellipse class="glow" cx="0" cy="-40" rx="200" ry="170" fill="url(#l-glow)" />
        <g transform="translate(0 -10)">
          <g class="fire">
            <g class="flick f1">
              <use
                href="#l-tongue"
                transform="translate(-92 0) scale(0.95) rotate(-8)"
                fill="url(#l-flameOuter)"
              />
            </g>
            <g class="flick f2">
              <use
                href="#l-tongue"
                transform="translate(92 0) scale(0.95) scale(-1 1) rotate(-8)"
                fill="url(#l-flameOuter)"
              />
            </g>
            <g class="flick f3">
              <use
                href="#l-tongue"
                transform="translate(0 -6) scale(1.25)"
                fill="url(#l-flameOuter)"
              />
            </g>
            <g class="flick f4">
              <use
                href="#l-core"
                transform="translate(-90 0) scale(0.9) rotate(-8)"
                fill="url(#l-flameInner)"
              />
            </g>
            <g class="flick f5">
              <use
                href="#l-core"
                transform="translate(90 0) scale(0.9) scale(-1 1) rotate(-8)"
                fill="url(#l-flameInner)"
              />
            </g>
            <g class="flick f6">
              <use
                href="#l-core"
                transform="translate(0 -6) scale(1.25)"
                fill="url(#l-flameInner)"
              />
            </g>
          </g>
        </g>
        <circle
          cx="-58"
          cy="20"
          r="118"
          fill="none"
          stroke="#ffffff"
          stroke-opacity="0.18"
          stroke-width="22"
        />
        <circle
          cx="58"
          cy="20"
          r="118"
          fill="none"
          stroke="#ffffff"
          stroke-opacity="0.18"
          stroke-width="22"
        />
        <text
          x="0"
          y="86"
          text-anchor="middle"
          font-family="'Segoe UI', Roboto, Arial, sanl-serif"
          font-weight="800"
          font-size="190"
          letter-spacing="-8"
          fill="#ffffff"
        >
          GG
        </text>
      </g>
    </svg>
  `,
  styles: `
    :host {
      display: inline-block;
      line-height: 0;
    }
    .logo {
      inline-size: 100%;
      block-size: auto;
      overflow: visible;
    }
    .flick,
    .fire,
    .glow {
      transform-box: fill-box;
      transform-origin: 50% 100%;
    }
    .glow {
      transform-origin: center;
    }
    :host(.burning) .logo {
      animation: shake 0.9s ease-out;
    }
    :host(.burning) .fire {
      animation: flare 0.9s cubic-bezier(0.3, 1.5, 0.5, 1);
    }
    :host(.burning) .flick {
      animation: flick 0.16s ease-in-out 6 alternate;
    }
    :host(.burning) .flick:nth-child(2n) {
      animation-duration: 0.12s;
      animation-iteration-count: 8;
    }
    :host(.burning) .glow {
      animation: glow 0.9s ease-out;
    }
    @keyframes flare {
      0% {
        transform: scale(1, 1);
      }
      25% {
        transform: scale(1.15, 1.45);
      }
      100% {
        transform: scale(1, 1);
      }
    }
    @keyframes flick {
      from {
        transform: scale(0.9, 0.82) skewX(-5deg);
      }
      to {
        transform: scale(1.06, 1.15) skewX(4deg);
      }
    }
    @keyframes glow {
      0% {
        opacity: 1;
        transform: scale(1);
      }
      25% {
        opacity: 1;
        transform: scale(1.4);
      }
      100% {
        opacity: 1;
        transform: scale(1);
      }
    }
    @keyframes shake {
      0%,
      100% {
        transform: none;
      }
      15% {
        transform: scale(1.12) rotate(-4deg);
      }
      30% {
        transform: scale(1.08) rotate(3deg);
      }
      45% {
        transform: scale(1.04) rotate(-2deg);
      }
    }
    @media (prefers-reduced-motion: reduce) {
      :host(.burning) * {
        animation: none !important;
      }
    }
  `,
})
export class Logo {
  protected readonly burning = signal(false);
  private timer?: ReturnType<typeof setTimeout>;

  burn(): void {
    clearTimeout(this.timer);
    this.burning.set(false);
    // Restart the animation on repeated taps.
    requestAnimationFrame(() => {
      this.burning.set(true);
      this.timer = setTimeout(() => this.burning.set(false), 950);
    });
  }
}
