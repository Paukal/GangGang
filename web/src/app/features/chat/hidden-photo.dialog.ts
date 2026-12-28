import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';

/** How long a hidden photo stays on screen. */
export const HIDDEN_SECONDS = 3;

export interface HiddenPhotoData {
  /** Loads the photos (object URLs); called once when the dialog opens. */
  load: () => Promise<string[]>;
}

/**
 * A hidden photo, shown once for 3 seconds, then it closes by itself. No saving: no long-press
 * menu or dragging (a screenshot can't be stopped from a web app).
 */
@Component({
  selector: 'app-hidden-photo',
  imports: [MatIconModule, MatProgressSpinnerModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="stage" (contextmenu)="$event.preventDefault()" (click)="close()">
      @if (failed()) {
        <p class="msg">Couldn't load the photo.</p>
      } @else if (urls().length) {
        @for (u of urls(); track u) {
          <img [src]="u" alt="Disappearing surprise" draggable="false" />
        }
      } @else {
        <mat-spinner diameter="40" />
      }
    </div>
    @if (urls().length) {
      <div class="bar" aria-hidden="true">
        <span class="fill" [style.animation-duration.s]="seconds"></span>
      </div>
      <span class="left" aria-live="polite">{{ left() }}</span>
    }
    <button type="button" class="close" (click)="close()" aria-label="Close">
      <mat-icon>close</mat-icon>
    </button>
  `,
  styles: `
    :host {
      position: relative;
      display: block;
      block-size: 100%;
      color-scheme: dark;
      background: var(--mat-sys-scrim);
      color: var(--mat-sys-on-surface);
      user-select: none;
      -webkit-user-select: none;
      -webkit-touch-callout: none;
    }
    .stage {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 8px;
      block-size: 100%;
    }
    img {
      max-inline-size: 100%;
      max-block-size: 100%;
      min-block-size: 0;
      flex: 0 1 auto;
      object-fit: contain;
      pointer-events: none;
    }
    .msg {
      margin: 0;
    }
    .bar {
      position: absolute;
      inset-block-start: max(8px, env(safe-area-inset-top));
      inset-inline: 12px 64px;
      block-size: 4px;
      border-radius: 2px;
      background: color-mix(in srgb, var(--mat-sys-on-surface) 30%, transparent);
      overflow: hidden;
    }
    .fill {
      display: block;
      block-size: 100%;
      background: var(--mat-sys-on-surface);
      transform-origin: left;
      animation: drain linear forwards;
    }
    @keyframes drain {
      from {
        transform: scaleX(1);
      }
      to {
        transform: scaleX(0);
      }
    }
    .left {
      position: absolute;
      inset-block-start: calc(max(8px, env(safe-area-inset-top)) + 10px);
      inset-inline-start: 12px;
      font: var(--mat-sys-title-medium);
    }
    .close {
      position: absolute;
      inset-block-start: max(8px, env(safe-area-inset-top));
      inset-inline-end: 8px;
      display: grid;
      place-items: center;
      inline-size: 44px;
      block-size: 44px;
      border: none;
      border-radius: 50%;
      background: color-mix(in srgb, var(--mat-sys-on-surface) 16%, transparent);
      color: inherit;
      cursor: pointer;
    }
  `,
})
export class HiddenPhotoDialog {
  private readonly data = inject<HiddenPhotoData>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<HiddenPhotoDialog>);
  protected readonly seconds = HIDDEN_SECONDS;
  protected readonly urls = signal<string[]>([]);
  protected readonly failed = signal(false);
  protected readonly left = signal(HIDDEN_SECONDS);
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    const destroy = inject(DestroyRef);
    destroy.onDestroy(() => {
      if (this.timer) clearInterval(this.timer);
      for (const u of this.urls()) URL.revokeObjectURL(u);
    });
    void this.data.load().then(
      (urls) => {
        if (destroy.destroyed) {
          for (const url of urls) URL.revokeObjectURL(url);
          return;
        }
        if (!urls.length) {
          this.failed.set(true);
          return;
        }
        this.urls.set(urls);
        this.timer = setInterval(() => {
          this.left.update((s) => s - 1);
          if (this.left() <= 0) this.close();
        }, 1000);
      },
      () => this.failed.set(true),
    );
  }

  protected close(): void {
    this.ref.close();
  }
}

export function openHiddenPhoto(dialog: MatDialog, load: () => Promise<string[]>) {
  return dialog.open(HiddenPhotoDialog, {
    data: { load } satisfies HiddenPhotoData,
    maxWidth: '100vw',
    maxHeight: '100dvh',
    width: '100vw',
    height: '100dvh',
    panelClass: 'photo-viewer-panel',
    ariaLabel: 'Disappearing surprise',
  });
}
