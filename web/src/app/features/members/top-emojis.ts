import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import { ClubService } from '../../core/club.service';
import { EmojiText } from '../emoji/emoji-text';
import { MembersData } from './members.data';

/** "Most used 😂 12 🔥 8 👍 5": a member's top 3 emojis from earlier group messages and reactions. */
@Component({
  selector: 'app-top-emojis',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmojiText],
  template: `
    @if (emojis().length) {
      <p class="top-emojis" aria-label="Most used emojis">
        <span class="muted">Most used</span>
        @for (e of emojis(); track e.emoji) {
          <span class="top-emoji">
            <app-emoji-text [value]="e.emoji" />
            <span class="muted">{{ e.uses }}</span>
          </span>
        }
      </p>
    }
  `,
  styles: `
    .top-emojis {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
      margin: 4px 0 0;
    }
    .top-emoji {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      font-size: 1.25rem;
    }
    .muted {
      color: var(--mat-sys-on-surface-variant);
      font: var(--mat-sys-label-medium);
    }
  `,
})
export class TopEmojis {
  private readonly data = inject(MembersData);
  private readonly club = inject(ClubService);
  readonly userId = input.required<string>();
  protected readonly emojis = signal<{ emoji: string; uses: number }[]>([]);

  constructor() {
    effect((onCleanup) => {
      const clubId = this.club.clubId();
      const userId = this.userId();
      this.emojis.set([]);
      if (!clubId) return;
      let active = true;
      onCleanup(() => {
        active = false;
      });
      void this.data.topEmojis(clubId, userId).then(
        (e) => {
          if (active && this.club.clubId() === clubId && this.userId() === userId)
            this.emojis.set(e);
        },
        (e) => console.warn('Could not load top emojis', e),
      );
    });
  }
}
