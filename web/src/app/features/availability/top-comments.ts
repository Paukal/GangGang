import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { AuthService } from '../../core/auth.service';
import { shortName } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { moodEmoji } from './availability.model';
import type { MemberRow } from '../members/members.data';
import { AvailabilityData } from './availability.data';

export interface MoodComment {
  user_id: string;
  score: number;
  comment: string | null;
}

/** "Top comments": this week's mood comments, most liked first, with a like button. */
@Component({
  selector: 'app-top-comments',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIconModule],
  template: `
    @if (rows().length) {
      <h3>Top comments</h3>
      <ul role="list">
        @for (c of rows(); track c.user_id) {
          <li>
            <span class="emoji" aria-hidden="true">{{ emoji(c.score) }}</span>
            <!-- prettier-ignore -->
            <span class="text"><strong>{{ c.name }}</strong><span class="muted"> · {{ c.comment }}</span></span>
            <button
              type="button"
              class="like"
              [class.on]="c.mine"
              [disabled]="c.own"
              [attr.aria-pressed]="c.own ? null : c.mine"
              [attr.aria-label]="
                c.own
                  ? c.count + ' likes'
                  : (c.mine ? 'Unlike' : 'Like') + ', ' + c.count + ' likes'
              "
              (click)="toggle(c.user_id, !c.mine)"
            >
              <mat-icon aria-hidden="true">thumb_up</mat-icon>
              @if (c.count) {
                <span>{{ c.count }}</span>
              }
            </button>
          </li>
        }
      </ul>
    }
  `,
  styles: `
    h3 {
      margin: 16px 0 12px;
      padding-block-start: 16px;
      border-block-start: 1px solid var(--mat-sys-outline-variant);
      font: var(--mat-sys-title-small);
    }
    ul {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 12px;
    }
    li {
      display: flex;
      align-items: center;
      gap: 10px;
      line-height: 1.4;
    }
    .emoji {
      font-size: 20px;
      line-height: 1;
    }
    .text {
      flex: 1;
      min-inline-size: 0;
    }
    .like {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      flex: none;
      min-block-size: 32px;
      padding: 0 6px;
      border: 0;
      border-radius: 16px;
      background: none;
      color: var(--mat-sys-on-surface-variant);
      font: var(--mat-sys-label-medium);
      cursor: pointer;
    }
    .like mat-icon {
      font-size: 18px;
      inline-size: 18px;
      block-size: 18px;
    }
    .like.on {
      color: var(--mat-sys-primary);
    }
    .like.on mat-icon {
      font-variation-settings: 'FILL' 1;
      animation: gg-pop 280ms cubic-bezier(0.2, 0.9, 0.3, 1.4) both;
    }
    @media (prefers-reduced-motion: reduce) {
      .like.on mat-icon {
        animation: none;
      }
    }
    .like:disabled {
      cursor: default;
    }
  `,
})
export class TopComments {
  private readonly data = inject(AvailabilityData);
  private readonly auth = inject(AuthService);
  private readonly notify = inject(NotifyService);

  readonly weekId = input.required<string>();
  readonly moods = input.required<MoodComment[]>();
  readonly members = input.required<MemberRow[]>();

  /** author id → people who liked it */
  private readonly likes = signal<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
  protected readonly emoji = moodEmoji;

  protected readonly rows = computed(() => {
    const me = this.auth.user()?.id;
    return this.moods()
      .filter((m) => !!m.comment?.trim())
      .map((m) => {
        const likers = this.likes().get(m.user_id) ?? new Set<string>();
        return {
          user_id: m.user_id,
          score: m.score,
          comment: m.comment,
          name: shortName(this.members().find((x) => x.user_id === m.user_id)?.profile) || 'Member',
          count: likers.size,
          mine: !!me && likers.has(me),
          own: m.user_id === me,
        };
      })
      .sort((a, b) => b.count - a.count || b.score - a.score);
  });

  constructor() {
    effect(() => {
      const weekId = this.weekId();
      this.data
        .getMoodLikes(weekId)
        .then((rows) => {
          if (this.weekId() !== weekId) return;
          const map = new Map<string, Set<string>>();
          for (const r of rows)
            map.set(r.author_id, (map.get(r.author_id) ?? new Set()).add(r.user_id));
          this.likes.set(map);
        })
        .catch((e) => console.warn('Could not load likes', e));
    });
  }

  async toggle(authorId: string, liked: boolean): Promise<void> {
    const me = this.auth.user()?.id;
    if (!me) return;
    const before = this.likes();
    this.setLike(authorId, me, liked);
    try {
      await this.data.setMoodLike(this.weekId(), authorId, liked);
    } catch (e) {
      this.likes.set(before);
      this.notify.error(e, 'Could not save your like.');
    }
  }

  private setLike(authorId: string, userId: string, liked: boolean): void {
    const next = new Map(this.likes());
    const set = new Set(next.get(authorId) ?? []);
    if (liked) set.add(userId);
    else set.delete(userId);
    next.set(authorId, set);
    this.likes.set(next);
  }
}
