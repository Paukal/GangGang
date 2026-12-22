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
import { AvailabilityData, type MoodReply } from './availability.data';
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
  is_visible?: boolean;
}

/** This week's moods, most reacted and commented first, with emoji reactions and comments. */
@Component({
  selector: 'app-top-comments',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIconModule, Emoji],
  template: `
    @if (rows().length) {
      @if (!inSheet()) {
        <h3>Moods and comments</h3>
      }
      <ul role="list">
        @for (c of shown(); track c.user_id) {
          <li>
            <span class="emoji" aria-hidden="true">{{ emoji(c.score) }}</span>
            <!-- prettier-ignore -->
            <span class="text"><strong>{{ c.name }}</strong>@if (c.comment) {<span class="muted"> · {{ c.comment }}</span>}</span>
            <button
              type="button"
              class="react"
              [attr.aria-label]="c.replies + ' comments. Tap to comment'"
              (click)="openThread(c.user_id)"
            >
              <mat-icon aria-hidden="true">chat_bubble_outline</mat-icon>
              @if (c.replies) {
                <span>{{ c.replies }}</span>
              }
            </button>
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
      @if (shown().length < rows().length) {
        <button type="button" class="all" (click)="openAll()">
          See all {{ rows().length }} moods
        </button>
      }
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
    .all {
      margin-block-start: 10px;
      padding: 0;
      border: 0;
      background: none;
      color: var(--mat-sys-primary);
      font: var(--mat-sys-label-large);
      cursor: pointer;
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
  /** From a notification (?mood=<user id>): open that mood's comments once. */
  readonly openFor = input<string | undefined>();
  readonly isAdmin = input(false);
  /** Show only the first few on Home; "See all" opens the full list. */
  readonly limit = input<number | null>(null);
  /** Inside the "all moods" pop-up (no heading). */
  readonly inSheet = input(false);

  private readonly replies = signal<MoodReply[]>([]);
  private opened: string | null = null;

  /** author id → (user id → emoji) */
  private readonly reactions = signal<ReadonlyMap<string, ReadonlyMap<string, string>>>(new Map());
  protected readonly emoji = moodEmoji;

  private name(id: string): string {
    return shortName(this.members().find((x) => x.user_id === id)?.profile) || 'Member';
  }

  protected readonly rows = computed(() => {
    const me = this.auth.user()?.id;
    const replyCount = new Map<string, number>();
    for (const r of this.replies())
      replyCount.set(r.author_id, (replyCount.get(r.author_id) ?? 0) + 1);
    return this.moods()
      .filter((m) => m.is_visible !== false)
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
          replies: replyCount.get(m.user_id) ?? 0,
          mine: (me && byUser.get(me)) || null,
          own: m.user_id === me,
          byUser,
        };
      })
      .sort(
        (a, b) =>
          b.count + b.replies - (a.count + a.replies) ||
          Number(!!b.comment) - Number(!!a.comment) ||
          b.score - a.score,
      );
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
    // Comments: on load and whenever one is added or removed (in any pop-up).
    effect(() => {
      const weekId = this.weekId();
      this.data.repliesChanged();
      void this.loadReplies(weekId);
    });
    // Notification tap: open the comments once the mood is on screen.
    effect(() => {
      const target = this.openFor();
      if (!target || this.opened === target) return;
      if (!this.rows().some((r) => r.user_id === target)) return;
      this.opened = target;
      queueMicrotask(() => this.openThread(target));
    });
  }

  private async loadReplies(weekId: string): Promise<void> {
    try {
      const list = await this.data.getMoodReplies(weekId);
      if (this.weekId() === weekId) this.replies.set(list);
    } catch (e) {
      console.warn('Could not load comments', e);
    }
  }

  protected readonly shown = computed(() => {
    const n = this.limit();
    return n ? this.rows().slice(0, n) : this.rows();
  });

  /** Everyone's mood this week in a pop-up (react or open comments from there). */
  async openAll(): Promise<void> {
    const { openMoodsSheet } = await import('./moods.sheet');
    openMoodsSheet(this.sheet, {
      weekId: this.weekId(),
      moods: this.moods(),
      members: this.members(),
      isAdmin: this.isAdmin(),
    })
      .afterDismissed()
      .subscribe(() => {
        this.reload();
      });
  }

  private reload(): void {
    const weekId = this.weekId();
    void this.loadReplies(weekId);
    this.data
      .getMoodLikes(weekId)
      .then((rows) => {
        const map = new Map<string, Map<string, string>>();
        for (const r of rows)
          map.set(r.author_id, (map.get(r.author_id) ?? new Map()).set(r.user_id, r.emoji));
        this.reactions.set(map);
      })
      .catch(() => undefined);
  }

  /** Comments on a mood (yours included). False when it isn't this week's mood. */
  async openThread(authorId: string): Promise<boolean> {
    const me = this.auth.user()?.id;
    const mood = this.moods().find((m) => m.user_id === authorId && m.is_visible !== false);
    if (!me || !mood) return false;
    const person = (id: string) => {
      const m = this.members().find((x) => x.user_id === id);
      return {
        id,
        name: shortName(m?.profile) || 'Member',
        avatarPath: m?.profile.avatar_path ?? null,
        avatarUrl: m?.profile.avatar_url ?? null,
      };
    };
    const people = new Map(this.members().map((m) => [m.user_id, person(m.user_id)]));
    const { openMoodThread } = await import('./mood-thread.sheet');
    const weekId = this.weekId();
    openMoodThread(this.sheet, {
      weekId,
      author: person(authorId),
      emoji: this.emoji(mood.score),
      comment: mood.comment?.trim() || null,
      replies: this.replies().filter((r) => r.author_id === authorId),
      myId: me,
      isAdmin: this.isAdmin(),
      people,
    })
      .afterDismissed()
      .subscribe(() => void this.loadReplies(weekId));
    return true;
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
