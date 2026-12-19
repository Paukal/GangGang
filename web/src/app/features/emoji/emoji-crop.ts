import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  input,
  signal,
  viewChild,
} from '@angular/core';

/** Size of the crop square on screen, px. */
const VIEW = 220;
/** Saved emoji size, px. */
const OUT = 128;
const MAX_ZOOM = 5;

/**
 * Square crop for a photo: drag to move, pinch / wheel / slider to zoom.
 * `crop()` returns the chosen square as a 128 px WebP (PNG where WebP can't be made).
 */
@Component({
  selector: 'app-emoji-crop',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="view"
      role="img"
      aria-label="Crop area: drag to move, pinch or use the slider to zoom"
      (pointerdown)="down($event)"
      (pointermove)="move($event)"
      (pointerup)="up($event)"
      (pointercancel)="up($event)"
      (wheel)="wheel($event)"
    >
      <img
        #img
        [src]="src()"
        alt=""
        draggable="false"
        (load)="loaded()"
        [style.width.px]="natural().w * scale()"
        [style.height.px]="natural().h * scale()"
        [style.transform]="'translate(' + x() + 'px, ' + y() + 'px)'"
      />
      <span class="ring" aria-hidden="true"></span>
    </div>
    <label class="zoom">
      <span class="sr">Zoom</span>
      <span aria-hidden="true">−</span>
      <input
        type="range"
        min="1"
        [max]="maxZoom"
        step="0.01"
        [value]="zoom()"
        (input)="setZoom(+$any($event.target).value)"
        aria-label="Zoom"
      />
      <span aria-hidden="true">+</span>
    </label>
  `,
  styles: `
    :host {
      display: grid;
      justify-items: center;
      gap: 8px;
    }
    .view {
      position: relative;
      inline-size: 220px;
      block-size: 220px;
      overflow: hidden;
      border-radius: 16px;
      background: var(--mat-sys-surface-container-highest);
      touch-action: none;
      cursor: grab;
    }
    .view:active {
      cursor: grabbing;
    }
    img {
      position: absolute;
      left: 0;
      top: 0;
      max-inline-size: none;
      transform-origin: 0 0;
      user-select: none;
      pointer-events: none;
    }
    /* Shows roughly how a round reaction chip will look; the whole square is kept. */
    .ring {
      position: absolute;
      inset: 0;
      border-radius: 50%;
      box-shadow: 0 0 0 999px color-mix(in srgb, var(--mat-sys-scrim) 35%, transparent);
      pointer-events: none;
    }
    .zoom {
      display: flex;
      align-items: center;
      gap: 8px;
      inline-size: 220px;
      color: var(--mat-sys-on-surface-variant);
    }
    .zoom input {
      flex: 1;
      accent-color: var(--mat-sys-primary);
    }
    .sr {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
  `,
})
export class EmojiCrop {
  readonly src = input.required<string>();
  protected readonly maxZoom = MAX_ZOOM;

  private readonly img = viewChild.required<ElementRef<HTMLImageElement>>('img');
  protected readonly natural = signal({ w: VIEW, h: VIEW });
  /** 1 = the photo just covers the square. */
  protected readonly zoom = signal(1);
  private readonly baseScale = computed(() => {
    const n = this.natural();
    return Math.max(VIEW / n.w, VIEW / n.h);
  });
  protected readonly scale = computed(() => this.baseScale() * this.zoom());
  /** Photo's top-left corner inside the square, px. */
  protected readonly x = signal(0);
  protected readonly y = signal(0);

  private readonly pointers = new Map<number, { x: number; y: number }>();
  private pinch: { dist: number; zoom: number } | null = null;

  protected loaded(): void {
    const el = this.img().nativeElement;
    this.natural.set({ w: el.naturalWidth || VIEW, h: el.naturalHeight || VIEW });
    this.zoom.set(1);
    // Centred.
    this.x.set((VIEW - this.natural().w * this.scale()) / 2);
    this.y.set((VIEW - this.natural().h * this.scale()) / 2);
  }

  protected down(e: PointerEvent): void {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.pointers.size === 2) this.pinch = { dist: this.distance(), zoom: this.zoom() };
  }

  protected move(e: PointerEvent): void {
    const prev = this.pointers.get(e.pointerId);
    if (!prev) return;
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.pinch && this.pointers.size >= 2) {
      const [a, b] = [...this.pointers.values()];
      const mid = { x: (a.x + b.x) / 2 - box.left, y: (a.y + b.y) / 2 - box.top };
      this.zoomAround(this.pinch.zoom * (this.distance() / this.pinch.dist), mid.x, mid.y);
      return;
    }
    this.x.update((v) => v + e.clientX - prev.x);
    this.y.update((v) => v + e.clientY - prev.y);
    this.clamp();
  }

  protected up(e: PointerEvent): void {
    this.pointers.delete(e.pointerId);
    if (this.pointers.size < 2) this.pinch = null;
  }

  protected wheel(e: WheelEvent): void {
    e.preventDefault();
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    this.zoomAround(
      this.zoom() * (e.deltaY < 0 ? 1.1 : 1 / 1.1),
      e.clientX - box.left,
      e.clientY - box.top,
    );
  }

  protected setZoom(z: number): void {
    this.zoomAround(z, VIEW / 2, VIEW / 2);
  }

  /** The chosen square as a small image. */
  async crop(): Promise<Blob> {
    const el = this.img().nativeElement;
    const s = this.scale();
    const canvas = document.createElement('canvas');
    canvas.width = OUT;
    canvas.height = OUT;
    const g = canvas.getContext('2d')!;
    g.imageSmoothingQuality = 'high';
    g.drawImage(el, -this.x() / s, -this.y() / s, VIEW / s, VIEW / s, 0, 0, OUT, OUT);
    const webp = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/webp', 0.9));
    if (webp && webp.type === 'image/webp') return webp;
    return new Promise((resolve, reject) =>
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Could not crop the photo.'))),
        'image/png',
      ),
    );
  }

  /** Zooms keeping the point (px, py) of the square still. */
  private zoomAround(z: number, px: number, py: number): void {
    const next = Math.min(MAX_ZOOM, Math.max(1, z));
    const before = this.scale();
    this.zoom.set(next);
    const k = this.scale() / before;
    this.x.update((v) => px - (px - v) * k);
    this.y.update((v) => py - (py - v) * k);
    this.clamp();
  }

  /** The photo always covers the whole square. */
  private clamp(): void {
    const n = this.natural();
    const s = this.scale();
    this.x.update((v) => Math.min(0, Math.max(VIEW - n.w * s, v)));
    this.y.update((v) => Math.min(0, Math.max(VIEW - n.h * s, v)));
  }

  private distance(): number {
    const [a, b] = [...this.pointers.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 1;
  }
}
