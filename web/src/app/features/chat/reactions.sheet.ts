import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MAT_BOTTOM_SHEET_DATA, MatBottomSheetRef } from '@angular/material/bottom-sheet';
import { Avatar } from '../../shared/ui/avatar';
import { Emoji } from '../emoji/emoji';

export interface ReactionEntry {
  userId: string;
  name: string;
  avatarPath: string | null;
  avatarUrl: string | null;
  emoji: string;
  mine: boolean;
}

/**
 * Who reacted with what (like Messenger). Filter by emoji at the top; your own row says
 * "Tap to remove", and tapping it closes the sheet with 'remove'.
 */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, Emoji],
  template: `
    <h2>Reactions</h2>
    <div class="tabs" role="tablist" aria-label="Filter by reaction">
      <button
        type="button"
        role="tab"
        [class.on]="filter() === null"
        [attr.aria-selected]="filter() === null"
        (click)="filter.set(null)"
      >
        All {{ data.length }}
      </button>
      @for (g of groups(); track g.emoji) {
        <button
          type="button"
          role="tab"
          [class.on]="filter() === g.emoji"
          [attr.aria-selected]="filter() === g.emoji"
          (click)="filter.set(g.emoji)"
        >
          <app-emoji [value]="g.emoji" />
          {{ g.count }}
        </button>
      }
    </div>
    <ul role="list">
      @for (r of shown(); track r.userId) {
        <li>
          @if (r.mine) {
            <button type="button" class="row" (click)="ref.dismiss('remove')">
              <app-avatar [path]="r.avatarPath" [url]="r.avatarUrl" [name]="r.name" [size]="40" />
              <span class="who">
                <strong>You</strong>
                <span class="muted">Tap to remove</span>
              </span>
              <app-emoji class="e" [value]="r.emoji" />
            </button>
          } @else {
            <div class="row">
              <app-avatar
                [path]="r.avatarPath"
                [url]="r.avatarUrl"
                [name]="r.name"
                [size]="40"
                [presenceOf]="r.userId"
              />
              <span class="who">
                <strong>{{ r.name }}</strong>
              </span>
              <app-emoji class="e" [value]="r.emoji" />
            </div>
          }
        </li>
      }
    </ul>
  `,
  styles: `
    :host {
      display: block;
      padding-block-end: 8px;
    }
    h2 {
      margin: 0 0 8px;
      font: var(--mat-sys-title-medium);
    }
    /* Wraps onto more lines instead of scrolling sideways (nothing gets cut off). */
    .tabs {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-block-end: 8px;
      button {
        flex: none;
        display: inline-flex;
        align-items: center;
        gap: 4px;
        min-block-size: 32px;
        padding: 0 12px;
        border: 1px solid var(--mat-sys-outline-variant);
        border-radius: 16px;
        background: none;
        color: var(--mat-sys-on-surface);
        font: var(--mat-sys-label-large);
        cursor: pointer;
      }
      button.on {
        border-color: var(--mat-sys-primary);
        background: var(--mat-sys-primary-container);
        color: var(--mat-sys-on-primary-container);
      }
    }
    ul {
      margin: 0;
      padding: 0;
      list-style: none;
      max-block-size: 55vh;
      overflow-y: auto;
      overflow-x: hidden;
    }
    .row {
      box-sizing: border-box;
      display: flex;
      align-items: center;
      gap: 12px;
      inline-size: 100%;
      padding: 8px 4px;
      border: 0;
      border-radius: 12px;
      background: none;
      color: inherit;
      font: inherit;
      text-align: start;
    }
    button.row {
      cursor: pointer;
    }
    button.row:hover {
      background: var(--mat-sys-surface-container-high);
    }
    .who {
      flex: 1;
      display: flex;
      flex-direction: column;
      min-inline-size: 0;
      font: var(--mat-sys-body-large);
      strong {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-weight: 500;
      }
      .muted {
        font: var(--mat-sys-body-small);
        color: var(--mat-sys-on-surface-variant);
      }
    }
    .e {
      font-size: 24px;
    }
  `,
})
export class ReactionsSheet {
  protected readonly data = inject<ReactionEntry[]>(MAT_BOTTOM_SHEET_DATA);
  protected readonly ref = inject<MatBottomSheetRef<ReactionsSheet, 'remove'>>(MatBottomSheetRef);
  protected readonly filter = signal<string | null>(null);

  protected readonly groups = computed(() => {
    const counts = new Map<string, number>();
    for (const r of this.data) counts.set(r.emoji, (counts.get(r.emoji) ?? 0) + 1);
    return [...counts.entries()]
      .map(([emoji, count]) => ({ emoji, count }))
      .sort((a, b) => b.count - a.count);
  });
  /** Me first, then everyone else. */
  protected readonly shown = computed(() => {
    const f = this.filter();
    const list = f ? this.data.filter((r) => r.emoji === f) : this.data;
    return [...list.filter((r) => r.mine), ...list.filter((r) => !r.mine)];
  });
}
