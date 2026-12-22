import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import {
  MAT_BOTTOM_SHEET_DATA,
  MatBottomSheet,
  MatBottomSheetRef,
} from '@angular/material/bottom-sheet';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { NotifyService } from '../../core/notify.service';
import { formatClubInstant, localDate } from '../../shared/time/club-time';
import { Avatar } from '../../shared/ui/avatar';
import { Emoji } from '../emoji/emoji';
import { AvailabilityData, type MoodReply } from './availability.data';

export interface MoodThreadPerson {
  id: string;
  name: string;
  avatarPath: string | null;
  avatarUrl: string | null;
}

export interface MoodThreadData {
  weekId: string;
  author: MoodThreadPerson;
  emoji: string;
  comment: string | null;
  replies: MoodReply[];
  myId: string;
  isAdmin: boolean;
  people: ReadonlyMap<string, MoodThreadPerson>;
}

/** Comments on someone's mood: read, write, remove your own. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, Emoji, FormsModule, MatButtonModule, MatIconModule],
  template: `
    <div class="mood">
      <span class="big" aria-hidden="true">{{ data.emoji }}</span>
      <span>
        <strong>{{ data.author.id === data.myId ? 'Your mood' : data.author.name }}</strong>
        @if (data.comment) {
          <span class="muted">
            ·
            <app-emoji [value]="data.comment" />
          </span>
        }
      </span>
    </div>
    <ul role="list">
      @for (r of replies(); track r.id) {
        <li>
          <button
            type="button"
            class="pic"
            [attr.aria-label]="who(r.user_id).name"
            (click)="profile(r.user_id)"
          >
            <app-avatar
              [path]="who(r.user_id).avatarPath"
              [url]="who(r.user_id).avatarUrl"
              [name]="who(r.user_id).name"
              [size]="32"
            />
          </button>
          <span class="bubble">
            <span class="top">
              <strong>{{ r.user_id === data.myId ? 'You' : who(r.user_id).name }}</strong>
              <span class="muted">{{ when(r.created_at) }}</span>
            </span>
            <span class="text"><app-emoji [value]="r.body" /></span>
          </span>
          @if (r.user_id === data.myId || data.isAdmin) {
            <button mat-icon-button type="button" aria-label="Delete comment" (click)="remove(r)">
              <mat-icon>delete</mat-icon>
            </button>
          }
        </li>
      } @empty {
        <li class="muted empty">No comments yet. Say something nice.</li>
      }
    </ul>
    <form class="write" (ngSubmit)="send()">
      <input
        #box
        name="body"
        [(ngModel)]="body"
        maxlength="500"
        autocomplete="off"
        [placeholder]="
          data.author.id === data.myId ? 'Reply…' : 'Comment on ' + data.author.name + '’s mood…'
        "
        aria-label="Write a comment"
      />
      <button mat-icon-button type="submit" aria-label="Send" [disabled]="busy() || !body.trim()">
        <mat-icon>send</mat-icon>
      </button>
    </form>
  `,
  styles: `
    :host {
      display: block;
      padding-block-end: 8px;
    }
    .mood {
      display: flex;
      align-items: center;
      gap: 10px;
      padding-block-end: 12px;
      border-block-end: 1px solid var(--mat-sys-outline-variant);
    }
    .big {
      font-size: 28px;
      line-height: 1;
    }
    .muted {
      color: var(--mat-sys-on-surface-variant);
    }
    ul {
      margin: 0;
      padding: 12px 0;
      list-style: none;
      display: grid;
      gap: 10px;
      max-block-size: 45vh;
      overflow-y: auto;
      overflow-x: hidden;
    }
    li {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      min-inline-size: 0;
    }
    .empty {
      display: block;
      text-align: center;
      padding: 8px;
    }
    .pic {
      padding: 0;
      border: 0;
      background: none;
      cursor: pointer;
    }
    .bubble {
      flex: 1;
      min-inline-size: 0;
      display: grid;
      gap: 2px;
      padding: 6px 10px;
      border-radius: 12px;
      background: var(--mat-sys-surface-container-high);
    }
    .top {
      display: flex;
      gap: 6px;
      align-items: baseline;
      font: var(--mat-sys-label-medium);
    }
    .text {
      overflow-wrap: anywhere;
      white-space: pre-wrap;
    }
    .write {
      display: flex;
      align-items: center;
      gap: 4px;
    }
    .write input {
      flex: 1;
      min-inline-size: 0;
      block-size: 40px;
      padding: 0 14px;
      border: 1px solid var(--mat-sys-outline-variant);
      border-radius: 20px;
      background: var(--mat-sys-surface-container);
      color: var(--mat-sys-on-surface);
      font: var(--mat-sys-body-medium);
    }
  `,
})
export class MoodThreadSheet {
  protected readonly data = inject<MoodThreadData>(MAT_BOTTOM_SHEET_DATA);
  private readonly ref = inject(MatBottomSheetRef<MoodThreadSheet>);
  private readonly avail = inject(AvailabilityData);
  private readonly notify = inject(NotifyService);
  private readonly router = inject(Router);
  private readonly box = viewChild<ElementRef<HTMLInputElement>>('box');

  protected readonly replies = signal<MoodReply[]>(this.data.replies);
  protected readonly busy = signal(false);
  protected body = '';
  private readonly unknown = computed<MoodThreadPerson>(() => ({
    id: '',
    name: 'Member',
    avatarPath: null,
    avatarUrl: null,
  }));

  protected who(id: string): MoodThreadPerson {
    return this.data.people.get(id) ?? this.unknown();
  }

  protected when(iso: string): string {
    const sameDay = localDate(new Date(iso)) === localDate();
    return formatClubInstant(
      iso,
      sameDay ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short' },
    );
  }

  protected profile(id: string): void {
    this.ref.dismiss();
    void this.router.navigate(['/members', id]);
  }

  protected async send(): Promise<void> {
    const text = this.body.trim();
    if (!text || this.busy()) return;
    this.busy.set(true);
    try {
      const saved = await this.avail.addMoodReply(this.data.weekId, this.data.author.id, text);
      this.replies.update((list) => [...list, saved]);
      this.body = '';
      this.box()?.nativeElement.focus();
    } catch (e) {
      this.notify.error(e, 'Could not post your comment.');
    } finally {
      this.busy.set(false);
    }
  }

  protected async remove(r: MoodReply): Promise<void> {
    const before = this.replies();
    this.replies.set(before.filter((x) => x.id !== r.id));
    try {
      await this.avail.deleteMoodReply(r.id);
    } catch (e) {
      this.replies.set(before);
      this.notify.error(e, 'Could not delete the comment.');
    }
  }
}

export function openMoodThread(sheet: MatBottomSheet, data: MoodThreadData) {
  return sheet.open<MoodThreadSheet, MoodThreadData>(MoodThreadSheet, {
    data,
    ariaLabel: 'Comments',
    // Focus the sheet itself, not the comment box: no keyboard popping up on open.
    autoFocus: 'dialog',
  });
}
