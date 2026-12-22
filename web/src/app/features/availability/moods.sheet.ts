import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MAT_BOTTOM_SHEET_DATA, MatBottomSheet } from '@angular/material/bottom-sheet';
import type { MemberRow } from '../members/members.data';
import { TopComments, type MoodComment } from './top-comments';

export interface MoodsSheetData {
  weekId: string;
  moods: MoodComment[];
  members: MemberRow[];
  isAdmin: boolean;
}

/** Group mood → everyone's mood this week: react, or open a mood's comments. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TopComments],
  template: `
    <h2>This week's moods</h2>
    <div class="list">
      <app-top-comments
        [weekId]="data.weekId"
        [moods]="data.moods"
        [members]="data.members"
        [isAdmin]="data.isAdmin"
        [inSheet]="true"
      />
    </div>
  `,
  styles: `
    :host {
      display: block;
      padding-block-end: 8px;
    }
    h2 {
      margin: 0 0 12px;
      font: var(--mat-sys-title-medium);
    }
    .list {
      max-block-size: 65vh;
      overflow-y: auto;
      overflow-x: hidden;
    }
  `,
})
export class MoodsSheet {
  protected readonly data = inject<MoodsSheetData>(MAT_BOTTOM_SHEET_DATA);
}

export function openMoodsSheet(sheet: MatBottomSheet, data: MoodsSheetData) {
  return sheet.open<MoodsSheet, MoodsSheetData>(MoodsSheet, {
    data,
    ariaLabel: "This week's moods",
  });
}
