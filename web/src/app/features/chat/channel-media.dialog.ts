import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { openPhotoViewer, type ViewerItem } from '../../shared/ui/photo-viewer';
import { AuthService } from '../../core/auth.service';
import { ChatData, type ChatPhoto } from './chat.data';

export interface ChannelMediaData {
  channelId: string;
  title: string;
}

const PAGE = 30;

/** Channel ⋮ → Media: every photo and video posted in this chat, newest first. Tap to view. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatDialogModule, MatButtonModule, MatIconModule, MatProgressSpinnerModule],
  template: `
    <h2 mat-dialog-title>Media · {{ data.title }}</h2>
    <mat-dialog-content>
      @if (photos().length) {
        <div class="grid">
          @for (p of photos(); track p.path; let i = $index) {
            <button
              type="button"
              class="thumb"
              (click)="open(i)"
              [attr.aria-label]="(p.kind === 'video' ? 'Play video ' : 'Open photo ') + (i + 1)"
            >
              @if (p.kind === 'video' && p.poster) {
                <img [src]="p.poster" alt="" />
                <mat-icon class="badge" aria-hidden="true">play_circle</mat-icon>
              } @else if (urls()[p.path]; as url) {
                <img [src]="url" alt="" loading="lazy" />
              }
            </button>
          }
        </div>
      } @else if (!loading()) {
        <p class="empty">
          <mat-icon aria-hidden="true">photo_library</mat-icon>
          No photos or videos in this chat yet.
        </p>
      }
      @if (loading()) {
        <div class="spinner"><mat-spinner diameter="32" /></div>
      } @else if (more()) {
        <button mat-button type="button" class="more" (click)="load()">Show older</button>
      }
      @if (failed()) {
        <p class="error">Couldn't load photos. Try again.</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" mat-dialog-close>Close</button>
    </mat-dialog-actions>
  `,
  styles: `
    .grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 3px;
      border-radius: 12px;
      overflow: hidden;
    }
    .thumb {
      position: relative;
      aspect-ratio: 1;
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
    .badge {
      position: absolute;
      inset: auto 4px 4px auto;
      color-scheme: dark;
      color: var(--mat-sys-on-surface);
      filter: drop-shadow(0 1px 2px var(--mat-sys-scrim));
    }
    .empty {
      display: flex;
      align-items: center;
      gap: 8px;
      color: var(--mat-sys-on-surface-variant);
    }
    .spinner {
      display: flex;
      justify-content: center;
      padding: 16px;
    }
    .more {
      display: block;
      margin: 8px auto 0;
    }
    .error {
      color: var(--mat-sys-error);
    }
  `,
})
export class ChannelMediaDialog {
  protected readonly data = inject<ChannelMediaData>(MAT_DIALOG_DATA);
  private readonly chat = inject(ChatData);
  private readonly auth = inject(AuthService);
  private readonly dialog = inject(MatDialog);

  protected readonly photos = signal<ChatPhoto[]>([]);
  protected readonly urls = signal<Record<string, string>>({});
  protected readonly loading = signal(false);
  protected readonly more = signal(false);
  protected readonly failed = signal(false);
  private before: string | undefined;

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.failed.set(false);
    try {
      const page = await this.chat.channelPhotos(
        this.data.channelId,
        PAGE,
        this.before,
        this.auth.user()?.id,
      );
      this.more.set(page.length === PAGE);
      this.before = page.at(-1)?.created_at ?? this.before;
      // Voice messages aren't media to look at.
      const added = page.flatMap((m) => m.photos).filter((p) => p.kind !== 'audio');
      this.photos.update((p) => [...p, ...added]);
      const urls = await Promise.all(added.map((p) => this.chat.photoUrl(p.path)));
      this.urls.update((u) => {
        const next = { ...u };
        added.forEach((p, i) => {
          if (urls[i]) next[p.path] = urls[i];
        });
        return next;
      });
    } catch {
      this.failed.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  protected open(index: number): void {
    const items: (ViewerItem | null)[] = this.photos().map((p) => {
      const url = this.urls()[p.path];
      if (!url) return null;
      return p.kind === 'video' ? { video: url, poster: p.poster } : url;
    });
    const loaded = items.filter((u): u is ViewerItem => !!u);
    if (!loaded.length) return;
    // Index among the loaded ones (all are, unless a link failed).
    const at = items.slice(0, index).filter(Boolean).length;
    openPhotoViewer(this.dialog, loaded, at);
  }
}
