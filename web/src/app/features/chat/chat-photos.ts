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
import { openPhotoViewer } from '../../shared/ui/photo-viewer';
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
    openPhotoViewer(this.dialog, urls, index);
  }
}
