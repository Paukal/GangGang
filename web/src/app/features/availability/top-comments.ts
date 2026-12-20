import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { MatBottomSheet } from '@angular/material/bottom-sheet';
import { MatIconModule } from '@angular/material/icon';
import { AuthService } from '../../core/auth.service';
import { shortName } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { moodEmoji } from './availability.model';
import type { MemberRow } from '../members/members.data';
import { AvailabilityData } from './availability.data';
import { Emoji } from '../emoji/emoji';
import {
  MessageActionsSheet,
  type MessageAction,
  type MessageActionsData,
} from '../chat/message-actions.sheet';

export interface MoodComment {
  user_id: string;
  score: number;
  comment: string | null;
}

/** "Top comments": this week's mood comments, most reacted first, with emoji reactions. */
@Component({
  selector: 'app-top-comments',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIconModule, Emoji],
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
              class="react"
              [class.on]="!!c.mine"
              [attr.aria-label]="label(c)"
              (click)="open(c)"
            >
              @if (c.top.length) {
                @for (e of c.top; track e) {
                  <app-emoji class="e" [value]="e" />
                }
                <span>{{ c.count }}</span>
              } @else {
                <mat-icon aria-hidden="true">add_reaction</mat-icon>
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
    .react {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      flex: none;
      min-block-size: 30px;
      padding: 0 8px;
      border: 1px solid var(--mat-sys-outline-variant);
      border-radius: 15px;
      background: none;
      color: var(--mat-sys-on-surface-variant);
      font: var(--mat-sys-label-medium);
      cursor: pointer;
    }
    .react .e {
      font-size: 15px;
      line-height: 1;
    }
    .react mat-icon {
      font-size: 18px;
      inline-size: 18px;
      block-size: 18px;
    }
    .react.on {
      border-color: var(--mat-sys-primary);
      background: var(--mat-sys-primary-container);
      color: var(--mat-sys-on-primary-container);
    }
  `,
})
export class TopComments {
  private readonly data = inject(AvailabilityData);
  private readonly auth = inject(AuthService);
  private readonly notify = inject(NotifyService);
  private readonly sheet = inject(MatBottomSheet);

  readonly weekId = input.required<string>();
  readonly moods = input.required<MoodComment[]>();
  readonly members = input.required<MemberRow[]>();

  /** author id → (user id → emoji) */
  private readonly reactions = signal<ReadonlyMap<string, ReadonlyMap<string, string>>>(new Map());
  protected readonly emoji = moodEmoji;

  private name(id: string): string {
    return shortName(this.members().find((x) => x.user_id === id)?.profile) || 'Member';
  }

  protected readonly rows = computed(() => {
    const me = this.auth.user()?.id;
    return this.moods()
      .filter((m) => !!m.comment?.trim())
      .map((m) => {
        const byUser = this.reactions().get(m.user_id) ?? new Map<string, string>();
        const counts = new Map<string, number>();
        for (const e of byUser.values()) counts.set(e, (counts.get(e) ?? 0) + 1);
        return {
          user_id: m.user_id,
          score: m.score,
          comment: m.comment,
          name: this.name(m.user_id),
          count: byUser.size,
          top: [...counts.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 3)
            .map(([e]) => e),
          mine: (me && byUser.get(me)) || null,
          own: m.user_id === me,
          byUser,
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
          const map = new Map<string, Map<string, string>>();
          for (const r of rows)
            map.set(r.author_id, (map.get(r.author_id) ?? new Map()).set(r.user_id, r.emoji));
          this.reactions.set(map);
        })
        .catch((e) => console.warn('Could not load reactions', e));
    });
  }

  protected label(c: { count: number; own: boolean; mine: string | null }): string {
    if (c.own) return `${c.count} reactions. Tap to see who reacted`;
    return c.mine ? `You reacted ${c.mine}. ${c.count} reactions` : `React. ${c.count} reactions`;
  }

  /** Reaction picker (your own comment: just who reacted). */
  protected open(c: {
    user_id: string;
    own: boolean;
    mine: string | null;
    byUser: ReadonlyMap<string, string>;
  }): void {
    const me = this.auth.user()?.id;
    const data: MessageActionsData = {
      mine: c.mine,
      canReact: !c.own,
      canCopy: false,
      canForward: false,
      canEdit: false,
      canDelete: false,
      reactors: [...c.byUser].map(([uid, emoji]) => ({
        name: uid === me ? 'You' : this.name(uid),
        emoji,
      })),
    };
    if (c.own && !data.reactors.length) return;
    this.sheet
      .open<MessageActionsSheet, MessageActionsData, MessageAction>(MessageActionsSheet, {
        data,
        ariaLabel: 'React',
      })
      .afterDismissed()
      .subscribe((action) => {
        if (action?.type === 'react') void this.react(c.user_id, action.emoji);
      });
  }

  private async react(authorId: string, emoji: string | null): Promise<void> {
    const me = this.auth.user()?.id;
    if (!me) return;
    const before = this.reactions();
    const next = new Map(before);
    const byUser = new Map(next.get(authorId) ?? []);
    if (emoji) byUser.set(me, emoji);
    else byUser.delete(me);
    next.set(authorId, byUser);
    this.reactions.set(next);
    try {
      await this.data.setMoodReaction(this.weekId(), authorId, emoji);
    } catch (e) {
      this.reactions.set(before);
      this.notify.error(e, 'Could not save your reaction.');
    }
  }
}
