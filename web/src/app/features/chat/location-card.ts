import {
  ChangeDetectionStrategy,
  Component,
  OnDestroy,
  computed,
  input,
  output,
  signal,
} from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { formatClubInstant } from '../../shared/time/club-time';
import { shortAgo } from '../../core/presence.service';

const ZOOM = 15;
const TILE = 256;

interface Tile {
  key: string;
  src: string;
  /** Offset from the map's centre, px. */
  dx: number;
  dy: number;
}

/** A shared location: small OpenStreetMap map with a pin, live status and "Open in Maps". */
@Component({
  selector: 'app-location-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIconModule],
  template: `
    @if (privateMap() && !showMap()) {
      <button type="button" class="open" (click)="showMap.set(true)">
        Show area on OpenStreetMap
      </button>
    } @else {
      <a
        class="map"
        [href]="mapsUrl()"
        target="_blank"
        rel="noopener noreferrer"
        [attr.aria-label]="'Open ' + title() + ' in Maps'"
      >
        @for (t of tiles(); track t.key) {
          <img
            [src]="t.src"
            alt=""
            width="256"
            height="256"
            loading="lazy"
            draggable="false"
            [style.left]="'calc(50% + ' + t.dx + 'px)'"
            [style.top]="'calc(50% + ' + t.dy + 'px)'"
          />
        }
        <span class="pin" [class.live]="isLive()" aria-hidden="true">
          <mat-icon>location_on</mat-icon>
        </span>
        <span class="credit">© OpenStreetMap</span>
      </a>
    }
    <div class="info">
      <span class="title">
        @if (isLive()) {
          <span class="dot" aria-hidden="true"></span>
        }
        {{ title() }}
      </span>
      @if (sub(); as s) {
        <span class="sub">{{ s }}</span>
      }
      <span class="actions">
        <a class="open" [href]="mapsUrl()" target="_blank" rel="noopener noreferrer">
          Open in Maps
        </a>
        @if (mine() && isLive()) {
          @if (canContinue()) {
            <button type="button" class="open" (click)="continueSharing.emit()">
              Continue on this device
            </button>
          }
          <button type="button" class="stop" (click)="stop.emit()">Stop sharing</button>
        }
      </span>
    </div>
  `,
  styles: `
    :host {
      display: grid;
      gap: 6px;
      inline-size: min(240px, 54vw);
      max-inline-size: 100%;
    }
    .map {
      position: relative;
      display: block;
      block-size: 130px;
      overflow: hidden;
      border-radius: 10px;
      background: var(--mat-sys-surface-container-high);
    }
    img {
      position: absolute;
      inline-size: 256px;
      block-size: 256px;
      max-inline-size: none;
      user-select: none;
      pointer-events: none;
    }
    .pin {
      position: absolute;
      left: 50%;
      top: 50%;
      translate: -50% -100%;
      display: flex;
      color: var(--mat-sys-error);
      filter: drop-shadow(0 1px 1px var(--mat-sys-shadow));
    }
    .pin mat-icon {
      inline-size: 34px;
      block-size: 34px;
      font-size: 34px;
    }
    .pin.live {
      color: var(--mat-sys-primary);
    }
    .credit {
      position: absolute;
      right: 0;
      bottom: 0;
      padding: 0 4px;
      font-size: 9px;
      line-height: 14px;
      color: var(--mat-sys-on-surface);
      background: color-mix(in srgb, var(--mat-sys-surface) 75%, transparent);
    }
    .info {
      display: grid;
      gap: 2px;
    }
    .title {
      display: flex;
      align-items: center;
      gap: 6px;
      font: var(--mat-sys-title-small);
    }
    .dot {
      inline-size: 8px;
      block-size: 8px;
      border-radius: 50%;
      background: var(--app-online);
      animation: live-pulse 1.2s ease-in-out infinite alternate;
    }
    @keyframes live-pulse {
      to {
        opacity: 0.35;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .dot {
        animation: none;
      }
    }
    .sub {
      font: var(--mat-sys-body-small);
      opacity: 0.85;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 4px 16px;
      margin-block-start: 2px;
    }
    .open,
    .stop {
      padding: 0;
      border: none;
      background: none;
      color: inherit;
      font: var(--mat-sys-label-large);
      text-decoration: underline;
      cursor: pointer;
    }
  `,
})
export class LocationCard implements OnDestroy {
  readonly lat = input.required<number>();
  readonly lng = input.required<number>();
  /** Last update (ISO). */
  readonly at = input<string | null>(null);
  /** Live shares: when it ends (ISO). */
  readonly liveUntil = input<string | null>(null);
  readonly canContinue = input(false);
  readonly continueSharing = output();
  readonly mine = input(false);
  readonly privateMap = input(false);
  protected readonly showMap = signal(false);
  readonly stop = output<void>();

  /** Re-evaluates "live" and "updated … ago" every 20 s. */
  private readonly now = signal(Date.now());
  private readonly tick = setInterval(() => this.now.set(Date.now()), 20_000);

  protected readonly isLive = computed(() => {
    const until = this.liveUntil();
    return !!until && Date.parse(until) > this.now();
  });

  protected readonly title = computed(() => {
    const until = this.liveUntil();
    if (!until) return 'Location';
    if (!this.isLive()) return 'Live location ended';
    return `Live location · until ${formatClubInstant(until, { hour: '2-digit', minute: '2-digit' })}`;
  });

  protected readonly sub = computed(() => {
    if (!this.liveUntil()) return null;
    const at = this.at();
    if (!at) return null;
    const ms = this.now() - Date.parse(at);
    if (!this.isLive())
      return `Last spot · ${formatClubInstant(at, { hour: '2-digit', minute: '2-digit' })}`;
    return ms < 60_000 ? 'Updated just now' : `Updated ${shortAgo(Date.parse(at), this.now())} ago`;
  });

  protected readonly mapsUrl = computed(
    () => `https://www.google.com/maps/search/?api=1&query=${this.lat()},${this.lng()}`,
  );

  /** 3×3 tiles around the point, positioned so the point sits in the middle of the map. */
  protected readonly tiles = computed<Tile[]>(() => {
    const n = 2 ** ZOOM;
    const lat = (Math.max(-85, Math.min(85, this.lat())) * Math.PI) / 180;
    const x = ((this.lng() + 180) / 360) * n * TILE;
    const y = ((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2) * n * TILE;
    const tx = Math.floor(x / TILE);
    const ty = Math.floor(y / TILE);
    const out: Tile[] = [];
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const cx = (((tx + i) % n) + n) % n;
        const cy = ty + j;
        if (cy < 0 || cy >= n) continue;
        out.push({
          key: `${cx}/${cy}`,
          src: `https://tile.openstreetmap.org/${ZOOM}/${cx}/${cy}.png`,
          dx: Math.round((tx + i) * TILE - x),
          dy: Math.round(cy * TILE - y),
        });
      }
    }
    return out;
  });

  ngOnDestroy(): void {
    clearInterval(this.tick);
  }
}
