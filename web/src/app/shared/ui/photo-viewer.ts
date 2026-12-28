import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { AvatarUrlService } from './avatar';

/** A photo URL, or a video (plays with sound and controls). */
export type ViewerItem = string | { video: string; poster?: string };

/** Full-screen photo or video; tap beside it to switch when there are more. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatDialogModule, MatButtonModule, MatIconModule],
  template: `
    <div class="stage" (click)="onStage($event)" (keydown.arrowRight)="next()" tabindex="-1">
      @if (video(); as v) {
        <video [src]="v.video" [poster]="v.poster ?? ''" controls autoplay playsinline loop></video>
      } @else {
        <img [src]="data.urls[index()]" alt="Photo" referrerpolicy="no-referrer" />
      }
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
    img,
    video {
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
  protected readonly data = inject<{ urls: ViewerItem[]; index: number }>(MAT_DIALOG_DATA);
  protected readonly index = signal(this.data.index);

  protected video(): { video: string; poster?: string } | null {
    const item = this.data.urls[this.index()];
    return typeof item === 'string' ? null : item;
  }

  /** Taps on the video itself are for its controls. */
  protected onStage(e: Event): void {
    if ((e.target as HTMLElement).tagName !== 'VIDEO') this.next();
  }

  protected next(): void {
    if (this.data.urls.length > 1) this.index.update((i) => (i + 1) % this.data.urls.length);
  }
}

/** Opens photos full screen (black background, close button). */
export function openPhotoViewer(dialog: MatDialog, urls: ViewerItem[], index = 0) {
  if (!urls.length) return;
  return dialog.open(PhotoViewer, {
    data: { urls, index: Math.min(index, urls.length - 1) },
    maxWidth: '100vw',
    maxHeight: '100dvh',
    width: '100vw',
    height: '100dvh',
    panelClass: 'photo-viewer-panel',
    ariaLabel: 'Photo',
  });
}

/** Whether a member has a photo to open (not just initials). */
export function hasAvatarPhoto(
  path: string | null | undefined,
  url: string | null | undefined,
): boolean {
  return !!path || !!url?.startsWith('https://');
}

/** Full-size address of a member's profile photo: uploaded photo, else their Google picture. */
export async function avatarPhotoSrc(
  urls: AvatarUrlService,
  path: string | null | undefined,
  url: string | null | undefined,
): Promise<string | null> {
  if (path?.startsWith('https://')) return path;
  if (path) {
    const signed = await urls.url(path);
    if (signed) return signed;
  }
  // Google account pictures come as small thumbnails ("=s96-c"); ask for a large one.
  if (url?.startsWith('https://')) return url.replace(/=s\d+(-c)?$/, '=s1024');
  return null;
}

/** The key likes and comments are stored under (matches profile_photo_key in SQL). */
export function avatarPhotoKey(
  path: string | null | undefined,
  url: string | null | undefined,
): string | null {
  return path || (url?.startsWith('https://') ? url : null);
}
