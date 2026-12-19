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
import { Emoji } from '../emoji/emoji';

/** "👍😂 3 💬 2" under a profile photo; tap to open the photo with its comments. */
@Component({
  selector: 'app-photo-stats',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Emoji, MatIconModule],
  template: `
    <!-- Only when there's a photo; counts show even at 0. -->
    @if (hasPhoto()) {
      <button
        type="button"
        (click)="opened.emit()"
        [attr.aria-label]="reactions() + ' reactions, ' + comments() + ' comments'"
      >
        @if (top(); as t) {
          <app-emoji class="emoji" aria-hidden="true" [value]="t" />
        } @else {
          <mat-icon aria-hidden="true">add_reaction</mat-icon>
        }
        {{ reactions() }}
        <mat-icon aria-hidden="true">chat_bubble</mat-icon>
        {{ comments() }}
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
    mat-icon {
      margin-inline-start: 6px;
    }
    mat-icon:first-child {
      margin-inline-start: 0;
    }
    .emoji {
      letter-spacing: -2px;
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

  protected readonly reactions = signal(0);
  /** The most used emoji (up to 3). */
  protected readonly top = signal('');
  protected readonly comments = signal(0);
  protected readonly hasPhoto = signal(false);

  constructor() {
    effect(() => {
      this.version();
      const owner = this.ownerId();
      const key = avatarPhotoKey(this.path(), this.url());
      this.hasPhoto.set(!!key);
      if (!key) {
        this.reactions.set(0);
        this.top.set('');
        this.comments.set(0);
        return;
      }
      this.social
        .load(owner, key)
        .then((r) => {
          this.reactions.set(r.reactions.length);
          this.top.set(topEmoji(r.reactions.map((x) => x.emoji)));
          this.comments.set(r.comments.length);
        })
        .catch((e) => console.warn('Could not load photo stats', e));
    });
  }
}

/** Up to three emoji, most used first. */
export function topEmoji(list: string[], max = 3): string {
  const counts = new Map<string, number>();
  for (const e of list) counts.set(e, (counts.get(e) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, max)
    .map(([e]) => e)
    .join('');
}
