import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { avatarPhotoKey } from '../../shared/ui/photo-viewer';
import { PhotoSocialData } from './photo-social.data';

/** "👍 3 · 💬 2" under a profile photo; tap to open the photo with its comments. */
@Component({
  selector: 'app-photo-stats',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIconModule],
  template: `
    @if (likes() || comments()) {
      <button type="button" (click)="opened.emit()" aria-label="Photo likes and comments">
        @if (likes()) {
          <mat-icon aria-hidden="true">thumb_up</mat-icon>
          {{ likes() }}
        }
        @if (comments()) {
          <mat-icon aria-hidden="true">chat_bubble</mat-icon>
          {{ comments() }}
        }
      </button>
    }
  `,
  styles: `
    button {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      margin-block-start: 4px;
      padding: 2px 8px;
      border: 0;
      border-radius: 12px;
      background: var(--mat-sys-surface-container-high);
      color: var(--mat-sys-on-surface-variant);
      font: var(--mat-sys-label-medium);
      cursor: pointer;
    }
    mat-icon {
      font-size: 14px;
      inline-size: 14px;
      block-size: 14px;
    }
    mat-icon:not(:first-child) {
      margin-inline-start: 6px;
    }
  `,
})
export class PhotoStats {
  private readonly social = inject(PhotoSocialData);
  readonly ownerId = input.required<string>();
  readonly path = input<string | null>(null);
  readonly url = input<string | null>(null);
  /** Bump to reload (e.g. after the photo dialog closes). */
  readonly version = input(0);
  readonly opened = output<void>();

  protected readonly likes = signal(0);
  protected readonly comments = signal(0);

  constructor() {
    effect(() => {
      this.version();
      const owner = this.ownerId();
      const key = avatarPhotoKey(this.path(), this.url());
      if (!key) {
        this.likes.set(0);
        this.comments.set(0);
        return;
      }
      this.social
        .load(owner, key)
        .then((r) => {
          this.likes.set(r.likes.length);
          this.comments.set(r.comments.length);
        })
        .catch((e) => console.warn('Could not load photo stats', e));
    });
  }
}
