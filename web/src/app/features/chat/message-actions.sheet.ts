import {
  ChangeDetectionStrategy,
  Component,
  CUSTOM_ELEMENTS_SCHEMA,
  ElementRef,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { MAT_BOTTOM_SHEET_DATA, MatBottomSheetRef } from '@angular/material/bottom-sheet';
import { MatIconModule } from '@angular/material/icon';
import { MatListModule } from '@angular/material/list';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { Emoji } from '../emoji/emoji';
import { ClubEmojiService } from '../emoji/club-emoji.service';

import { favoriteReactions, noteReaction } from './reaction-favorites';

export interface MessageActionsData {
  /** The caller's current reaction, if any. */
  mine: string | null;
  canReact: boolean;
  canCopy: boolean;
  canForward: boolean;
  canReply?: boolean;
  canEdit: boolean;
  /** Editing someone else's message: once a day, costs 5 points. */
  editCosts?: boolean;
  canDelete: boolean;
  /** Admin: turn this photo into a gamble surprise. */
  gamble?: boolean;
  /** Admin: wrap this photo message as a present, or unwrap it. */
  gift?: 'wrap' | 'unwrap' | null;
  /** Offer "Pin" or "Unpin" (null: neither). */
  pin?: 'pin' | 'unpin' | null;
  /** Who reacted with what (names already resolved). */
  reactors: { name: string; emoji: string }[];
}

export type MessageAction =
  | { type: 'react'; emoji: string | null }
  | { type: 'reply' }
  | { type: 'copy' }
  | { type: 'forward' }
  | { type: 'edit' }
  | { type: 'gamble' }
  | { type: 'delete' }
  | { type: 'pin' }
  | { type: 'gift' };

/** Long-press / hover sheet for a chat message: react, copy, edit, delete. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Emoji, MatIconModule, MatListModule, MatProgressSpinnerModule],
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `
    @if (data.canReact) {
      @if (!picking()) {
        <div class="quick" role="group" aria-label="React">
          @for (e of quick; track e; let i = $index) {
            <button
              type="button"
              class="emoji gg-pop"
              [style.--i]="i"
              [class.on]="data.mine === e"
              [attr.aria-pressed]="data.mine === e"
              (click)="react(e)"
            >
              <app-emoji [value]="e" />
            </button>
          }
          @if (data.mine && !quick.includes(data.mine)) {
            <button
              type="button"
              class="emoji on gg-pop"
              [style.--i]="quick.length"
              aria-pressed="true"
              (click)="react(data.mine)"
            >
              <app-emoji [value]="data.mine" />
            </button>
          }
          <button
            type="button"
            class="emoji more gg-pop"
            [style.--i]="quick.length + 1"
            aria-label="More emoji"
            (click)="openPicker()"
          >
            <mat-icon>add</mat-icon>
          </button>
        </div>
      } @else {
        <div class="picker">
          @if (!pickerReady()) {
            <mat-spinner diameter="32" />
          }
          <div #pickerHost class="picker-host"></div>
        </div>
      }
    }

    @if (!picking()) {
      @if (data.reactors.length) {
        <ul class="reactors" aria-label="Reactions">
          @for (r of data.reactors; track $index) {
            <li>
              <app-emoji class="r-emoji" [value]="r.emoji" />
              {{ r.name }}
            </li>
          }
        </ul>
      }
      @if (
        data.canReply ||
        data.canCopy ||
        data.canForward ||
        data.canEdit ||
        data.canDelete ||
        data.pin ||
        data.gift
      ) {
        <mat-action-list>
          @if (data.canReply) {
            <button mat-list-item type="button" (click)="done({ type: 'reply' })">
              <mat-icon matListItemIcon>reply</mat-icon>
              <span matListItemTitle>Reply</span>
            </button>
          }
          @if (data.canCopy) {
            <button mat-list-item type="button" (click)="done({ type: 'copy' })">
              <mat-icon matListItemIcon>content_copy</mat-icon>
              <span matListItemTitle>Copy text</span>
            </button>
          }
          @if (data.canForward) {
            <button mat-list-item type="button" (click)="done({ type: 'forward' })">
              <mat-icon matListItemIcon>forward</mat-icon>
              <span matListItemTitle>Forward</span>
            </button>
          }
          @if (data.pin) {
            <button mat-list-item type="button" (click)="done({ type: 'pin' })">
              <mat-icon matListItemIcon>
                {{ data.pin === 'pin' ? 'push_pin' : 'keep_off' }}
              </mat-icon>
              <span matListItemTitle>{{ data.pin === 'pin' ? 'Pin' : 'Unpin' }}</span>
            </button>
          }
          @if (data.canEdit) {
            <button mat-list-item type="button" (click)="done({ type: 'edit' })">
              <mat-icon matListItemIcon>edit</mat-icon>
              <span matListItemTitle>{{ data.editCosts ? 'Edit their message' : 'Edit' }}</span>
              @if (data.editCosts) {
                <span matListItemLine>cost: 2pts · once a day</span>
              }
            </button>
          }
          @if (data.gamble) {
            <button mat-list-item type="button" (click)="done({ type: 'gamble' })">
              <mat-icon matListItemIcon>casino</mat-icon>
              <span matListItemTitle>Make it a gamble</span>
            </button>
          }
          @if (data.gift) {
            <button mat-list-item type="button" (click)="done({ type: 'gift' })">
              <mat-icon matListItemIcon>redeem</mat-icon>
              <span matListItemTitle>
                {{ data.gift === 'wrap' ? 'Wrap as a surprise' : 'Unwrap the surprise' }}
              </span>
            </button>
          }
          @if (data.canDelete) {
            <button mat-list-item type="button" (click)="done({ type: 'delete' })">
              <mat-icon matListItemIcon>delete</mat-icon>
              <span matListItemTitle>Delete</span>
            </button>
          }
        </mat-action-list>
      }
    }
  `,
  styles: `
    :host {
      display: block;
      padding-block: 8px;
      /* The finger may still be down when the sheet opens: don't select the emoji under it. */
      -webkit-user-select: none;
      user-select: none;
      -webkit-touch-callout: none;
    }
    .quick {
      display: flex;
      flex-wrap: wrap;
      justify-content: center;
      gap: 2px;
      padding: 4px 0 8px;
    }
    .emoji {
      display: grid;
      place-items: center;
      inline-size: 40px;
      block-size: 40px;
      border: none;
      border-radius: 50%;
      background: var(--mat-sys-surface-container-highest);
      color: var(--mat-sys-on-surface);
      font-size: 22px;
      line-height: 1;
      cursor: pointer;
    }
    .emoji.on {
      background: var(--mat-sys-primary-container);
      outline: 2px solid var(--mat-sys-primary);
    }
    .emoji:focus-visible {
      outline: 2px solid var(--mat-sys-primary);
    }
    .picker {
      display: grid;
      place-items: center;
      min-block-size: 120px;
    }
    .picker-host {
      inline-size: 100%;
    }
    .picker-host emoji-picker {
      inline-size: 100%;
      block-size: min(60dvh, 420px);
      --background: var(--mat-sys-surface-container-low);
      --border-color: var(--mat-sys-outline-variant);
      --input-border-color: var(--mat-sys-outline);
      --input-font-color: var(--mat-sys-on-surface);
      --input-placeholder-color: var(--mat-sys-on-surface-variant);
      --indicator-color: var(--mat-sys-primary);
      --outline-color: var(--mat-sys-primary);
      --button-hover-background: var(--mat-sys-surface-container-highest);
      --button-active-background: var(--mat-sys-secondary-container);
      --category-font-color: var(--mat-sys-on-surface-variant);
    }
    .reactors {
      display: flex;
      flex-wrap: wrap;
      gap: 4px 16px;
      margin: 0;
      padding: 8px 16px;
      list-style: none;
      border-block-start: 1px solid var(--mat-sys-outline-variant);
      font: var(--mat-sys-body-medium);
    }
    .r-emoji {
      margin-inline-end: 4px;
    }
  `,
})
export class MessageActionsSheet {
  protected readonly data = inject<MessageActionsData>(MAT_BOTTOM_SHEET_DATA);
  private readonly ref =
    inject<MatBottomSheetRef<MessageActionsSheet, MessageAction>>(MatBottomSheetRef);
  private readonly clubEmoji = inject(ClubEmojiService);
  /** Your most-used reactions first; defaults fill the rest. */
  protected readonly quick = favoriteReactions(
    (e) => !/^:[a-z0-9_]+:$/.test(e) || !!this.clubEmoji.urlOf(e),
  );
  protected readonly picking = signal(false);
  protected readonly pickerReady = signal(false);
  private readonly pickerHost = viewChild<ElementRef<HTMLElement>>('pickerHost');

  protected react(emoji: string): void {
    // Tapping your current reaction removes it.
    this.done({ type: 'react', emoji: this.data.mine === emoji ? null : emoji });
  }

  protected done(action: MessageAction): void {
    if (action.type === 'react' && action.emoji && this.data.canReact) noteReaction(action.emoji);
    this.ref.dismiss(action);
  }

  /** Loads the full picker (and its emoji list from our own site) on first use. */
  protected async openPicker(): Promise<void> {
    this.picking.set(true);
    const { Picker } = await import('emoji-picker-element');
    const host = this.pickerHost()?.nativeElement;
    if (!host) return;
    // Club emoji show first in the picker, under "Club".
    const customEmoji = this.clubEmoji
      .list()
      .filter((e) => e.url)
      .map((e) => ({ name: e.name, shortcodes: [e.name], url: e.url!, category: 'Club' }));
    const picker = new Picker({ dataSource: '/emoji/data.json', customEmoji });
    // Follow the app's chosen theme (the picker otherwise follows the OS).
    const scheme = getComputedStyle(document.documentElement).colorScheme;
    if (scheme === 'dark' || scheme === 'light') picker.classList.add(scheme);
    picker.addEventListener('emoji-click', (e) => {
      const unicode = e.detail.unicode;
      if (unicode) this.done({ type: 'react', emoji: unicode });
      else if (e.detail.name) this.done({ type: 'react', emoji: `:${e.detail.name}:` });
    });
    host.appendChild(picker);
    this.pickerReady.set(true);
  }
}
