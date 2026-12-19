import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatBottomSheet } from '@angular/material/bottom-sheet';
import { LongPress } from '../../shared/ui/long-press';
import {
  MessageActionsSheet,
  type MessageAction,
  type MessageActionsData,
} from '../chat/message-actions.sheet';
import { AuthService } from '../../core/auth.service';
import { ClubService, displayName } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { shortAgo } from '../../core/presence.service';
import { Avatar, AvatarUrlService } from '../../shared/ui/avatar';
import { avatarPhotoKey, avatarPhotoSrc } from '../../shared/ui/photo-viewer';
import { MembersData, type MemberRow } from './members.data';
import { PhotoSocialData, type PhotoComment } from './photo-social.data';
import { Emoji } from '../emoji/emoji';

interface ProfilePhotoData {
  ownerId: string;
  src: string;
  photoKey: string;
  /** Open with the comments showing. */
  comments?: boolean;
}

/** A member's profile photo full screen, with emoji reactions and comments. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Emoji, FormsModule, MatDialogModule, MatButtonModule, MatIconModule, Avatar, LongPress],
  template: `
    <div class="stage">
      <img [src]="data.src" alt="Profile photo" referrerpolicy="no-referrer" />
    </div>
    <button mat-icon-button mat-dialog-close class="close" aria-label="Close">
      <mat-icon>close</mat-icon>
    </button>

    <div class="bar">
      <!-- Tap: 👍 (or take yours back). Long-press / right-click: any emoji. -->
      <button
        type="button"
        class="act"
        [class.on]="!!mine()"
        [disabled]="own()"
        [attr.aria-pressed]="own() ? null : !!mine()"
        [attr.aria-label]="
          mine() ? 'Remove your reaction ' + mine() : 'React with a like. Long-press for more'
        "
        (click)="quickReact()"
        (appLongPress)="pickReaction()"
      >
        @if (mine(); as e) {
          <app-emoji class="mine" aria-hidden="true" [value]="e" />
        } @else {
          <mat-icon aria-hidden="true">thumb_up</mat-icon>
        }
      </button>
      @if (!own()) {
        <button type="button" class="act more" aria-label="More reactions" (click)="pickReaction()">
          <mat-icon aria-hidden="true">add_reaction</mat-icon>
        </button>
      }
      <button
        type="button"
        class="act"
        [attr.aria-expanded]="open()"
        [attr.aria-label]="comments().length + ' comments'"
        (click)="open.set(!open())"
      >
        <mat-icon aria-hidden="true">chat_bubble</mat-icon>
        <span>{{ comments().length || '' }}</span>
      </button>
      @if (summary(); as sum) {
        <button type="button" class="likers" (click)="showReactors()" aria-label="Who reacted">
          {{ sum }}
        </button>
      }
    </div>

    @if (open()) {
      <section class="comments" aria-label="Comments">
        <ul role="list">
          @for (c of comments(); track c.id) {
            <li>
              <app-avatar
                [path]="member(c.user_id)?.profile?.avatar_path ?? null"
                [url]="member(c.user_id)?.profile?.avatar_url ?? null"
                [name]="name(c.user_id)"
                [size]="28"
              />
              <!-- prettier-ignore -->
              <p><strong>{{ name(c.user_id) }}</strong> {{ c.body }}<span class="when"> · {{ ago(c.created_at) }}</span></p>
              @if (canDelete(c)) {
                <button
                  mat-icon-button
                  type="button"
                  class="del"
                  aria-label="Delete comment"
                  (click)="remove(c)"
                >
                  <mat-icon>delete</mat-icon>
                </button>
              }
            </li>
          } @empty {
            <li class="none">No comments yet.</li>
          }
        </ul>
        <form (ngSubmit)="send()">
          <input
            #box
            name="body"
            [(ngModel)]="draft"
            maxlength="500"
            autocomplete="off"
            placeholder="Write a comment"
            aria-label="Write a comment"
          />
          <button
            mat-icon-button
            type="submit"
            (mousedown)="$event.preventDefault()"
            [disabled]="!draft.trim() || sending()"
            aria-label="Post comment"
          >
            <mat-icon>send</mat-icon>
          </button>
        </form>
      </section>
    }
  `,
  styles: `
    :host {
      position: relative;
      display: flex;
      flex-direction: column;
      block-size: 100%;
      color-scheme: dark;
      background: var(--mat-sys-scrim);
      color: var(--mat-sys-on-surface);
    }
    .stage {
      flex: 1;
      min-block-size: 0;
      display: grid;
      place-items: center;
    }
    img {
      max-inline-size: 100%;
      max-block-size: 100%;
      object-fit: contain;
    }
    .close {
      position: absolute;
      inset-block-start: max(8px, env(safe-area-inset-top));
      inset-inline-end: 8px;
      background: var(--mat-sys-surface-container);
    }
    .bar {
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 8px 12px;
      padding-block-end: max(8px, env(safe-area-inset-bottom));
    }
    .act {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-block-size: 40px;
      padding: 0 12px;
      border: 0;
      border-radius: 20px;
      background: var(--mat-sys-surface-container);
      color: inherit;
      font: var(--mat-sys-label-large);
      cursor: pointer;
    }
    .act.on {
      color: var(--mat-sys-primary);
    }
    .act.more {
      padding: 0 10px;
    }
    .mine {
      font-size: 20px;
      line-height: 1;
    }
    .act:disabled {
      cursor: default;
    }
    .likers {
      flex: 1;
      padding: 0;
      border: 0;
      background: none;
      text-align: start;
      cursor: pointer;
      min-inline-size: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font: var(--mat-sys-body-small);
      color: var(--mat-sys-on-surface-variant);
    }
    .comments {
      display: flex;
      flex-direction: column;
      max-block-size: 50%;
      background: var(--mat-sys-surface-container-low);
      border-start-start-radius: 16px;
      border-start-end-radius: 16px;
    }
    ul {
      list-style: none;
      margin: 0;
      padding: 12px 12px 4px;
      overflow-y: auto;
      display: grid;
      gap: 10px;
    }
    li {
      display: flex;
      align-items: flex-start;
      gap: 8px;
    }
    li p {
      flex: 1;
      min-inline-size: 0;
      margin: 4px 0 0;
      overflow-wrap: anywhere;
      font: var(--mat-sys-body-medium);
    }
    .when,
    .none {
      color: var(--mat-sys-on-surface-variant);
    }
    .del {
      margin-block-start: -6px;
    }
    form {
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 8px 8px 8px 12px;
      padding-block-end: max(8px, env(safe-area-inset-bottom));
      border-block-start: 1px solid var(--mat-sys-outline-variant);
    }
    input {
      flex: 1;
      min-inline-size: 0;
      block-size: 40px;
      padding: 0 14px;
      border: 1px solid var(--mat-sys-outline);
      border-radius: 20px;
      background: transparent;
      color: inherit;
      font: var(--mat-sys-body-large);
    }
  `,
})
export class ProfilePhotoDialog {
  protected readonly data = inject<ProfilePhotoData>(MAT_DIALOG_DATA);
  private readonly social = inject(PhotoSocialData);
  private readonly auth = inject(AuthService);
  private readonly club = inject(ClubService);
  private readonly membersData = inject(MembersData);
  private readonly notify = inject(NotifyService);
  private readonly sheet = inject(MatBottomSheet);
  private readonly box = viewChild<ElementRef<HTMLInputElement>>('box');

  /** user id → their emoji */
  protected readonly reactions = signal<ReadonlyMap<string, string>>(new Map());
  protected readonly comments = signal<PhotoComment[]>([]);
  protected readonly open = signal(!!this.data.comments);
  protected readonly sending = signal(false);
  protected draft = '';
  private readonly members = signal<Map<string, MemberRow>>(new Map());
  private readonly me = computed(() => this.auth.user()?.id ?? null);

  protected readonly own = computed(() => this.me() === this.data.ownerId);
  protected readonly mine = computed(() => {
    const me = this.me();
    return (me && this.reactions().get(me)) || null;
  });
  /** "👍 3  😂 1" */
  protected readonly summary = computed(() => {
    const counts = new Map<string, number>();
    for (const e of this.reactions().values()) counts.set(e, (counts.get(e) ?? 0) + 1);
    if (!counts.size) return null;
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([e, n]) => `${e} ${n}`)
      .join('  ');
  });

  constructor() {
    void this.load();
  }

  protected member(id: string): MemberRow | undefined {
    return this.members().get(id);
  }
  protected name(id: string): string {
    return displayName(this.members().get(id)?.profile) || 'Member';
  }
  protected ago(at: string): string {
    return shortAgo(Date.parse(at));
  }
  protected canDelete(c: PhotoComment): boolean {
    return c.user_id === this.me() || this.own() || this.club.isAdmin();
  }

  private async load(): Promise<void> {
    try {
      const clubId = this.club.clubId();
      const [social, members] = await Promise.all([
        this.social.load(this.data.ownerId, this.data.photoKey),
        clubId ? this.membersData.list(clubId, ['active', 'paused', 'former']) : [],
      ]);
      this.members.set(new Map(members.map((m) => [m.user_id, m])));
      this.reactions.set(new Map(social.reactions.map((r) => [r.user_id, r.emoji])));
      this.comments.set(social.comments);
    } catch (e) {
      this.notify.error(e, 'Could not load reactions and comments.');
    }
  }

  /** Tap: 👍, or take your reaction back. */
  protected quickReact(): void {
    void this.react(this.mine() ? null : '👍');
  }

  /** The chat's reaction row (+ any emoji), with who reacted. */
  protected pickReaction(): void {
    this.openSheet(!this.own());
  }

  protected showReactors(): void {
    this.openSheet(!this.own());
  }

  private openSheet(canReact: boolean): void {
    const data: MessageActionsData = {
      mine: this.mine(),
      canReact,
      canCopy: false,
      canForward: false,
      canEdit: false,
      canDelete: false,
      reactors: [...this.reactions()].map(([id, emoji]) => ({ name: this.name(id), emoji })),
    };
    this.sheet
      .open<MessageActionsSheet, MessageActionsData, MessageAction>(MessageActionsSheet, { data })
      .afterDismissed()
      .subscribe((a) => {
        if (a?.type === 'react') void this.react(a.emoji);
      });
  }

  private async react(emoji: string | null): Promise<void> {
    const me = this.me();
    if (!me || this.own()) return;
    const before = this.reactions();
    const next = new Map(before);
    if (emoji) next.set(me, emoji);
    else next.delete(me);
    this.reactions.set(next);
    try {
      await this.social.react(this.data.ownerId, emoji);
    } catch (e) {
      this.reactions.set(before);
      this.notify.error(e, 'Could not save your reaction.');
    }
  }

  protected async send(): Promise<void> {
    const body = this.draft.trim();
    if (!body || this.sending()) return;
    this.sending.set(true);
    try {
      const c = await this.social.comment(this.data.ownerId, body);
      this.comments.update((list) => [...list, c]);
      this.draft = '';
      this.box()?.nativeElement.focus();
    } catch (e) {
      this.notify.error(e, 'Could not post your comment.');
    } finally {
      this.sending.set(false);
    }
  }

  protected async remove(c: PhotoComment): Promise<void> {
    const before = this.comments();
    this.comments.set(before.filter((x) => x.id !== c.id));
    try {
      await this.social.deleteComment(c.id);
    } catch (e) {
      this.comments.set(before);
      this.notify.error(e, 'Could not delete the comment.');
    }
  }
}

/** Opens a member's profile photo with reactions and comments; resolves when it's closed. */
export async function openProfilePhoto(
  dialog: MatDialog,
  urls: AvatarUrlService,
  ownerId: string,
  path: string | null | undefined,
  url: string | null | undefined,
  comments = false,
): Promise<void> {
  const [src, photoKey] = [await avatarPhotoSrc(urls, path, url), avatarPhotoKey(path, url)];
  if (!src || !photoKey) return;
  const ref = dialog.open(ProfilePhotoDialog, {
    data: { ownerId, src, photoKey, comments } satisfies ProfilePhotoData,
    maxWidth: '100vw',
    maxHeight: '100dvh',
    width: '100vw',
    height: '100dvh',
    panelClass: 'photo-viewer-panel',
    ariaLabel: 'Profile photo',
  });
  await new Promise<void>((resolve) => ref.afterClosed().subscribe(() => resolve()));
}
