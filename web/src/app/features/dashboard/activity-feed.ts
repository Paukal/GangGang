import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { shortName } from '../../core/club.service';
import { shortAgo } from '../../core/presence.service';
import { Avatar } from '../../shared/ui/avatar';
import { moodEmoji } from '../availability/availability.model';
import type { MemberRow } from '../members/members.data';
import { ActivityData, type Activity } from './activity.data';

interface Line {
  id: string;
  actorId: string;
  actor: MemberRow['profile'] | null;
  actorName: string;
  /** Text after the name, e.g. "changed their profile photo". */
  text: string;
  /** Second person, linked (photo comments). */
  targetId: string | null;
  targetName: string | null;
  emoji: string | null;
  /** Photo reaction emoji (may be a club emoji code). */
  reaction: string | null;
  /** Meet they organized ("+20"). */
  organized: string | null;
  ago: string;
}

/** "Latest activity" on Home: photo changes, comments and reactions, and shared moods. */
import { Emoji } from '../emoji/emoji';
import { StoryTap } from '../out/story-tap';
@Component({
  selector: 'app-activity-feed',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [StoryTap, RouterLink, Avatar, Emoji],
  template: `
    @if (lines().length) {
      <ul class="feed">
        @for (l of lines(); track l.id) {
          <li>
            <a class="who" [routerLink]="['/members', l.actorId]" [attr.aria-label]="l.actorName">
              <app-avatar
                [appStoryTap]="l.actorId"
                [path]="l.actor?.avatar_path ?? null"
                [url]="l.actor?.avatar_url ?? null"
                [name]="l.actorName"
                [size]="32"
              />
            </a>
            <span class="text">
              <a [routerLink]="['/members', l.actorId]">{{ l.actorName }}</a>
              @if (l.reaction) {
                reacted
                <app-emoji class="emoji" [value]="l.reaction" />
                to
                <a [routerLink]="['/members', l.targetId]">{{ l.targetName }}'s</a>
                photo
              } @else if (l.targetId) {
                commented on
                <a [routerLink]="['/members', l.targetId]">{{ l.targetName }}'s</a>
                photo
              } @else if (l.organized) {
                organized {{ l.organized }}
                <a class="plus" routerLink="/leaderboard">+20</a>
              } @else if (l.emoji) {
                is in
                <span class="emoji">{{ l.emoji }}</span>
                mood
              } @else {
                {{ l.text }}
              }
            </span>
            <span class="ago">{{ l.ago }}</span>
          </li>
        }
      </ul>
    } @else if (loaded()) {
      <span class="muted">Nothing new yet.</span>
    }
  `,
  styles: `
    .feed {
      display: grid;
      gap: 10px;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    li {
      display: flex;
      align-items: center;
      gap: 12px;
      min-inline-size: 0;
    }
    .who {
      flex: none;
      display: flex;
      text-decoration: none;
    }
    .text {
      flex: 1;
      min-inline-size: 0;
      font: var(--mat-sys-body-medium);
      overflow-wrap: anywhere;
    }
    .text a {
      color: inherit;
      font-weight: 500;
      text-decoration: none;
    }
    .text a:hover {
      text-decoration: underline;
    }
    .emoji {
      font-size: 1.15em;
    }
    .ago {
      flex: none;
      font: var(--mat-sys-label-small);
      color: var(--mat-sys-on-surface-variant);
    }
    .muted {
      color: var(--mat-sys-on-surface-variant);
    }
    .plus {
      font-weight: 600;
      color: var(--mat-sys-tertiary);
      text-decoration: none;
    }
  `,
})
export class ActivityFeed {
  private readonly data = inject(ActivityData);

  readonly clubId = input.required<string>();
  readonly members = input<MemberRow[]>([]);

  private readonly items = signal<Activity[]>([]);
  protected readonly loaded = signal(false);

  protected readonly lines = computed<Line[]>(() => {
    const byId = new Map(this.members().map((m) => [m.user_id, m.profile]));
    const now = Date.now();
    // Only each person's latest mood (older weeks' moods would repeat them).
    const seenMood = new Set<string>();
    const items = this.items().filter((a) => {
      if (a.kind !== 'mood') return true;
      if (seenMood.has(a.actor_id)) return false;
      seenMood.add(a.actor_id);
      return true;
    });
    return items.slice(0, 6).map((a) => {
      const actor = byId.get(a.actor_id) ?? null;
      const target = a.target_id ? (byId.get(a.target_id) ?? null) : null;
      return {
        id: a.id,
        actorId: a.actor_id,
        actor,
        actorName: actor ? shortName(actor) : 'A former member',
        text: a.kind === 'photo_changed' ? 'changed their profile photo' : '',
        targetId: a.kind === 'photo_comment' || a.kind === 'photo_reaction' ? a.target_id : null,
        reaction: a.kind === 'photo_reaction' ? a.emoji : null,
        targetName: target ? shortName(target) : 'someone',
        emoji: a.kind === 'mood' ? moodEmoji(a.score) : null,
        organized: a.kind === 'organized' ? (a.detail ?? 'a meet') : null,
        ago: shortAgo(Date.parse(a.created_at), now),
      };
    });
  });

  constructor() {
    effect(() => {
      const clubId = this.clubId();
      void this.data
        .latest(clubId)
        .then((rows) => this.items.set(rows))
        // The feed is a nice-to-have: Home still works without it.
        .catch(() => this.items.set([]))
        .finally(() => this.loaded.set(true));
    });
  }
}
