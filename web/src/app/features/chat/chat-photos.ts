import {
  ChangeDetectionStrategy,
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
import { ChatData, type ChatPhoto } from './chat.data';

/** The photos of one message: 1 large or 2 side by side. Tap to view full screen. */
@Component({
  selector: 'app-chat-photos',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (p of shown(); track p.key; let i = $index) {
      <button
        type="button"
        class="photo"
        [style.aspect-ratio]="ratio(p)"
        (click)="open(i)"
        [attr.aria-label]="'Open photo ' + (i + 1)"
      >
        @if (urls()[i]; as url) {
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
  `,
  host: { '[class.two]': 'shown().length > 1' },
})
export class ChatPhotos {
  private readonly data = inject(ChatData);
  private readonly dialog = inject(MatDialog);

  /** Stored photos (signed URLs are fetched). */
  readonly photos = input<ChatPhoto[]>([]);
  /** Local previews of a message still sending (object URLs). */
  readonly local = input<{ url: string; w: number; h: number }[] | null>(null);

  protected readonly shown = computed(() => {
    const local = this.local();
    if (local?.length) return local.map((p, i) => ({ key: 'l' + i, w: p.w, h: p.h }));
    return this.photos().map((p) => ({ key: p.path, w: p.w, h: p.h }));
  });
  protected readonly urls = signal<(string | null)[]>([]);

  constructor() {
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
    const urls = this.urls().filter((u): u is string => !!u);
    if (!urls.length) return;
    this.dialog.open(PhotoViewer, {
      data: { urls, index: Math.min(index, urls.length - 1) },
      maxWidth: '100vw',
      maxHeight: '100dvh',
      width: '100vw',
      height: '100dvh',
      panelClass: 'photo-viewer-panel',
      ariaLabel: 'Photo',
    });
  }
}

/** Full-screen photo; tap the other half to switch when there are two. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatDialogModule, MatButtonModule, MatIconModule],
  template: `
    <div class="stage" (click)="next()" (keydown.arrowRight)="next()" tabindex="-1">
      <img [src]="data.urls[index()]" alt="Photo" />
    </div>
    <button mat-icon-button mat-dialog-close class="close" aria-label="Close">
      <mat-icon>close</mat-icon>
    </button>
    @if (data.urls.length > 1) {
      <span class="count">{{ index() + 1 }} / {{ data.urls.length }}</span>
    }
  `,
  styles: `
    :host {
      position: relative;
      display: block;
      block-size: 100%;
      /* Always dark, like a photo viewer; tokens follow color-scheme. */
      color-scheme: dark;
      background: var(--mat-sys-scrim);
      color: var(--mat-sys-on-surface);
    }
    .stage {
      display: grid;
      place-items: center;
      block-size: 100%;
      outline: none;
    }
    img {
      max-inline-size: 100%;
      max-block-size: 100%;
      object-fit: contain;
    }
    .close {
      position: absolute;
      inset-block-start: max(8px, env(safe-area-inset-top));
      inset-inline-end: 8px;
      background: var(--mat-sys-surface-container);
    }
    .count {
      position: absolute;
      inset-block-end: max(16px, env(safe-area-inset-bottom));
      inset-inline: 0;
      text-align: center;
      font: var(--mat-sys-label-large);
    }
  `,
})
export class PhotoViewer {
  protected readonly data = inject<{ urls: string[]; index: number }>(MAT_DIALOG_DATA);
  protected readonly index = signal(this.data.index);

  protected next(): void {
    if (this.data.urls.length > 1) this.index.update((i) => (i + 1) % this.data.urls.length);
  }
}
