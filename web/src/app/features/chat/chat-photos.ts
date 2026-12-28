import {
  ChangeDetectionStrategy,
  DestroyRef,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { openPhotoViewer, type ViewerItem } from '../../shared/ui/photo-viewer';
import { ChatData, type ChatPhoto } from './chat.data';

/** A photo or video still sending: object URL (photo) or preview frame (video). */
export interface LocalMedia {
  url: string;
  w: number;
  h: number;
  poster?: string;
  duration?: number;
  /** Voice message (shown by app-voice-note, not here). */
  audio?: boolean;
  peaks?: string;
}

/** The photos/videos of one message: 1 large or 2 side by side. Tap to view full screen. */
@Component({
  selector: 'app-chat-photos',
  imports: [MatIconModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (p of shown(); track p.key; let i = $index) {
      <button
        type="button"
        class="photo"
        [style.aspect-ratio]="ratio(p)"
        (click)="open(i)"
        [attr.aria-label]="(p.poster ? 'Play video ' : 'Open photo ') + (i + 1)"
      >
        @if (p.poster) {
          <img [src]="p.poster" alt="" />
          <span class="play" aria-hidden="true"><mat-icon>play_arrow</mat-icon></span>
          @if (p.duration) {
            <span class="len">0:{{ p.duration < 9.5 ? '0' : '' }}{{ round(p.duration) }}</span>
          }
        } @else if (urls()[i]; as url) {
          <img [src]="url" alt="" loading="lazy" />
        }
      </button>
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: 3px;
      /* Fixed width so the space is reserved before the image loads. */
      /* Fits inside a 75%-wide bubble even on 320 px phones. */
      inline-size: min(260px, 58vw);
      border-radius: 12px;
      overflow: hidden;
    }
    :host(.two) {
      grid-template-columns: 1fr 1fr;
    }
    .photo {
      position: relative;
      display: block;
      inline-size: 100%;
      max-block-size: 320px;
      padding: 0;
      border: none;
      background: var(--mat-sys-surface-container-highest);
      cursor: zoom-in;
    }
    img {
      display: block;
      inline-size: 100%;
      block-size: 100%;
      object-fit: cover;
    }
    /* Video: ▶ in the middle, length in the corner (always on a dark backdrop). */
    .play {
      position: absolute;
      inset: 50% auto auto 50%;
      translate: -50% -50%;
      display: grid;
      place-items: center;
      inline-size: 48px;
      block-size: 48px;
      border-radius: 50%;
      color-scheme: dark;
      background: color-mix(in srgb, var(--mat-sys-scrim) 55%, transparent);
      color: var(--mat-sys-on-surface);
    }
    .play mat-icon {
      font-size: 32px;
      inline-size: 32px;
      block-size: 32px;
    }
    .len {
      position: absolute;
      inset: auto 6px 6px auto;
      padding: 1px 6px;
      border-radius: 8px;
      color-scheme: dark;
      background: color-mix(in srgb, var(--mat-sys-scrim) 55%, transparent);
      color: var(--mat-sys-on-surface);
      font: var(--mat-sys-label-small);
    }
  `,
  host: { '[class.two]': 'shown().length > 1' },
})
export class ChatPhotos {
  private readonly data = inject(ChatData);
  private readonly dialog = inject(MatDialog);

  /** Stored photos (signed URLs are fetched). */
  readonly photos = input<ChatPhoto[]>([]);
  /** Local previews of a message still sending (object URLs). */
  readonly local = input<LocalMedia[] | null>(null);

  protected readonly shown = computed(() => {
    const local = this.local();
    if (local?.length)
      return local.map((p, i) => ({
        key: 'l' + i,
        w: p.w,
        h: p.h,
        poster: p.poster,
        duration: p.duration,
      }));
    return this.photos().map((p) => ({
      key: p.path,
      w: p.w,
      h: p.h,
      poster: p.kind === 'video' ? p.poster : undefined,
      duration: p.duration,
    }));
  });
  protected readonly round = Math.round;
  protected readonly urls = signal<(string | null)[]>([]);

  private viewer?: ReturnType<typeof openPhotoViewer>;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.viewer?.close());
    effect((onCleanup) => {
      const local = this.local();
      const photos = this.photos();
      if (local?.length) {
        this.urls.set(local.map((p) => p.url));
        return;
      }
      let alive = true;
      onCleanup(() => (alive = false));
      void Promise.all(photos.map((p) => this.data.photoUrl(p.path))).then((u) => {
        if (alive) this.urls.set(u);
      });
    });
  }

  /** Two photos are cropped square; one keeps its shape (within limits). */
  protected ratio(p: { w: number; h: number }): string {
    if (this.shown().length > 1) return '1';
    const r = Math.min(Math.max(p.w / p.h, 0.6), 2);
    return String(r);
  }

  protected open(index: number): void {
    const shown = this.shown();
    const items: ViewerItem[] = [];
    this.urls().forEach((url, i) => {
      if (!url) return;
      const poster = shown[i]?.poster;
      items.push(poster ? { video: url, poster } : url);
    });
    if (!items.length) return;
    this.viewer = openPhotoViewer(this.dialog, items, index);
  }
}
