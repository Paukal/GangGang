import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { NotifyService } from '../../core/notify.service';

export interface Spot {
  lat: number;
  lng: number;
}

export interface SpotPickerData {
  spot: Spot | null;
}

/** 'remove' takes the event off the map; undefined = cancelled. */
export type SpotPickerResult = Spot | 'remove' | undefined;

const TILE = 256;
const MIN_ZOOM = 5;
const MAX_ZOOM = 18;
/** Vilnius old town, when there's nothing better to start from. */
const FALLBACK: Spot = { lat: 54.6872, lng: 25.2797 };

/** World pixel coordinates (Web Mercator) at a zoom level. */
function project(s: Spot, z: number): { x: number; y: number } {
  const n = 2 ** z * TILE;
  const lat = (Math.max(-85, Math.min(85, s.lat)) * Math.PI) / 180;
  return {
    x: ((s.lng + 180) / 360) * n,
    y: ((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2) * n,
  };
}

function unproject(x: number, y: number, z: number): Spot {
  const n = 2 ** z * TILE;
  const lng = (x / n) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
  return { lat, lng: ((((lng + 180) % 360) + 360) % 360) - 180 };
}

/** Drag the map under a fixed pin to set where an event happens. */
@Component({
  selector: 'app-spot-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatDialogModule, MatButtonModule, MatIconModule],
  template: `
    <h2 mat-dialog-title>Spot on the map</h2>
    <mat-dialog-content>
      <p class="muted">
        Drag the map until the pin is on the place. While the event is on, people who open GangGang
        near it are checked in automatically.
      </p>
      <div
        class="map"
        role="application"
        aria-label="Map. Drag to move it under the pin."
        (pointerdown)="down($event)"
        (pointermove)="move($event)"
        (pointerup)="up($event)"
        (pointercancel)="up($event)"
        (wheel)="wheel($event)"
      >
        @for (t of tiles(); track t.key) {
          <img
            [src]="t.src"
            alt=""
            width="256"
            height="256"
            draggable="false"
            [style.left]="'calc(50% + ' + t.dx + 'px)'"
            [style.top]="'calc(50% + ' + t.dy + 'px)'"
          />
        }
        <span class="pin" aria-hidden="true"><mat-icon>location_on</mat-icon></span>
        <div class="zoom">
          <button
            type="button"
            aria-label="Zoom in"
            (pointerdown)="$event.stopPropagation()"
            (click)="zoomBy(1)"
          >
            <mat-icon>add</mat-icon>
          </button>
          <button
            type="button"
            aria-label="Zoom out"
            (pointerdown)="$event.stopPropagation()"
            (click)="zoomBy(-1)"
          >
            <mat-icon>remove</mat-icon>
          </button>
        </div>
        <span class="credit">© OpenStreetMap</span>
      </div>
      <button
        mat-stroked-button
        type="button"
        class="locate"
        [disabled]="locating()"
        (click)="locate()"
      >
        <mat-icon>my_location</mat-icon>
        {{ locating() ? 'Finding you…' : 'Use my location' }}
      </button>
    </mat-dialog-content>
    <mat-dialog-actions>
      @if (data.spot) {
        <button mat-button type="button" class="remove" (click)="ref.close('remove')">
          Remove
        </button>
      }
      <span class="spacer"></span>
      <button mat-button type="button" mat-dialog-close>Cancel</button>
      <button mat-flat-button type="button" (click)="ref.close(center())">Save spot</button>
    </mat-dialog-actions>
  `,
  styles: `
    .muted {
      margin: 0 0 12px;
      color: var(--mat-sys-on-surface-variant);
      font: var(--mat-sys-body-medium);
    }
    .map {
      position: relative;
      block-size: min(56vh, 340px);
      overflow: hidden;
      border-radius: 12px;
      background: var(--mat-sys-surface-container-high);
      touch-action: none;
      cursor: grab;
      user-select: none;
    }
    .map:active {
      cursor: grabbing;
    }
    img {
      position: absolute;
      inline-size: 256px;
      block-size: 256px;
      max-inline-size: none;
      pointer-events: none;
    }
    .pin {
      position: absolute;
      left: 50%;
      top: 50%;
      translate: -50% -100%;
      display: flex;
      color: var(--mat-sys-error);
      filter: drop-shadow(0 1px 2px var(--mat-sys-shadow));
      pointer-events: none;
    }
    .pin mat-icon {
      inline-size: 40px;
      block-size: 40px;
      font-size: 40px;
    }
    .zoom {
      position: absolute;
      inset-block-start: 8px;
      inset-inline-end: 8px;
      display: grid;
      gap: 4px;
    }
    .zoom button {
      display: grid;
      place-items: center;
      inline-size: 36px;
      block-size: 36px;
      padding: 0;
      border: none;
      border-radius: 8px;
      background: var(--mat-sys-surface);
      color: var(--mat-sys-on-surface);
      box-shadow: 0 1px 3px var(--mat-sys-shadow);
      cursor: pointer;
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
    .locate {
      margin-block-start: 12px;
    }
    .spacer {
      flex: 1;
    }
    .remove {
      color: var(--mat-sys-error);
    }
  `,
})
export class SpotPickerDialog {
  protected readonly data = inject<SpotPickerData>(MAT_DIALOG_DATA);
  protected readonly ref = inject(MatDialogRef<SpotPickerDialog, SpotPickerResult>);
  private readonly notify = inject(NotifyService);

  protected readonly zoom = signal(this.data.spot ? 17 : 15);
  protected readonly center = signal<Spot>(this.data.spot ?? FALLBACK);
  protected readonly locating = signal(false);
  private drag: { id: number; x: number; y: number } | null = null;

  constructor() {
    // A new spot starts where you are, if the phone already allows it.
    if (!this.data.spot) void this.locate(true);
  }

  /** 5×5 tiles around the centre, positioned so the centre sits under the pin. */
  protected readonly tiles = computed(() => {
    const z = this.zoom();
    const n = 2 ** z;
    const { x, y } = project(this.center(), z);
    const tx = Math.floor(x / TILE);
    const ty = Math.floor(y / TILE);
    const out: { key: string; src: string; dx: number; dy: number }[] = [];
    for (let i = -2; i <= 2; i++) {
      for (let j = -2; j <= 2; j++) {
        const cx = (((tx + i) % n) + n) % n;
        const cy = ty + j;
        if (cy < 0 || cy >= n) continue;
        out.push({
          key: `${z}/${tx + i}/${cy}`,
          src: `https://tile.openstreetmap.org/${z}/${cx}/${cy}.png`,
          dx: Math.round((tx + i) * TILE - x),
          dy: Math.round(cy * TILE - y),
        });
      }
    }
    return out;
  });

  protected down(e: PointerEvent): void {
    if (this.drag) return;
    this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }

  protected move(e: PointerEvent): void {
    if (!this.drag || this.drag.id !== e.pointerId) return;
    const z = this.zoom();
    const p = project(this.center(), z);
    const dx = e.clientX - this.drag.x;
    const dy = e.clientY - this.drag.y;
    this.drag.x = e.clientX;
    this.drag.y = e.clientY;
    this.center.set(unproject(p.x - dx, p.y - dy, z));
  }

  protected up(e: PointerEvent): void {
    if (this.drag?.id === e.pointerId) this.drag = null;
  }

  protected wheel(e: WheelEvent): void {
    e.preventDefault();
    this.zoomBy(e.deltaY < 0 ? 1 : -1);
  }

  protected zoomBy(step: number): void {
    this.zoom.update((z) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z + step)));
  }

  protected async locate(quiet = false): Promise<void> {
    if (!('geolocation' in navigator)) {
      if (!quiet) this.notify.success('This phone can’t share its location.');
      return;
    }
    if (quiet) {
      // Don't pop a permission prompt just for opening the map.
      const state = await navigator.permissions
        ?.query({ name: 'geolocation' })
        .then((p) => p.state)
        .catch(() => 'prompt');
      if (state !== 'granted') return;
    }
    this.locating.set(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        this.locating.set(false);
        this.center.set({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        this.zoom.set(17);
      },
      () => {
        this.locating.set(false);
        if (!quiet)
          this.notify.success('Couldn’t get your location. Check the location permission.');
      },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 },
    );
  }
}
