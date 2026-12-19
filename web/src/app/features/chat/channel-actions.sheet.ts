import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MAT_BOTTOM_SHEET_DATA, MatBottomSheetRef } from '@angular/material/bottom-sheet';
import { MatIconModule } from '@angular/material/icon';
import { MatListModule } from '@angular/material/list';

export interface ChannelActionsData {
  name: string;
  unread: boolean;
  muted: boolean;
}
export type ChannelAction = 'read' | 'unread' | 'mute' | 'unmute';

/** Long-press sheet for a channel in the chat list. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIconModule, MatListModule],
  template: `
    <h2>{{ data.name }}</h2>
    <mat-action-list>
      @if (data.unread) {
        <button mat-list-item type="button" (click)="done('read')">
          <mat-icon matListItemIcon>mark_chat_read</mat-icon>
          <span matListItemTitle>Mark as read</span>
        </button>
      } @else {
        <button mat-list-item type="button" (click)="done('unread')">
          <mat-icon matListItemIcon>mark_chat_unread</mat-icon>
          <span matListItemTitle>Mark as unread</span>
        </button>
      }
      <button mat-list-item type="button" (click)="done(data.muted ? 'unmute' : 'mute')">
        <mat-icon matListItemIcon>
          {{ data.muted ? 'notifications_active' : 'notifications_off' }}
        </mat-icon>
        <span matListItemTitle>
          {{ data.muted ? 'Unmute notifications' : 'Mute notifications' }}
        </span>
      </button>
    </mat-action-list>
  `,
  styles: `
    h2 {
      margin: 8px 16px 4px;
      font: var(--mat-sys-title-medium);
    }
  `,
})
export class ChannelActionsSheet {
  protected readonly data = inject<ChannelActionsData>(MAT_BOTTOM_SHEET_DATA);
  private readonly ref = inject(MatBottomSheetRef<ChannelActionsSheet, ChannelAction>);

  protected done(action: ChannelAction): void {
    this.ref.dismiss(action);
  }
}
