import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Router } from '@angular/router';
import {
  MAT_BOTTOM_SHEET_DATA,
  MatBottomSheet,
  MatBottomSheetRef,
} from '@angular/material/bottom-sheet';
import { formatClubInstant, localDate } from '../../shared/time/club-time';
import { Avatar } from '../../shared/ui/avatar';
import type { Person } from './people';

export interface SeenEntry extends Person {
  /** When they last read the chat (at or after this message). */
  at: number;
}

/** Tap "Seen by": who has seen the message and when they read the chat. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar],
  template: `
    <h2>Seen by {{ data.length }}</h2>
    <ul role="list">
      @for (p of data; track p.id) {
        <li>
          <button type="button" class="row" (click)="open(p.id)">
            <app-avatar
              [path]="p.avatarPath"
              [url]="p.avatarUrl"
              [name]="p.name"
              [size]="40"
              [presenceOf]="p.id"
            />
            <span class="who">{{ p.name }}</span>
            <span class="when">{{ when(p.at) }}</span>
          </button>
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
      cursor: pointer;
    }
    .row:hover {
      background: var(--mat-sys-surface-container-high);
    }
    .who {
      flex: 1;
      min-inline-size: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font: var(--mat-sys-body-large);
    }
    .when {
      flex: none;
      font: var(--mat-sys-body-small);
      color: var(--mat-sys-on-surface-variant);
    }
  `,
})
export class SeenBySheet {
  protected readonly data = inject<SeenEntry[]>(MAT_BOTTOM_SHEET_DATA);
  private readonly ref = inject(MatBottomSheetRef);
  private readonly router = inject(Router);

  protected when(at: number): string {
    const d = new Date(at);
    const today = localDate(d) === localDate();
    return (
      'Seen ' +
      formatClubInstant(
        d.toISOString(),
        today
          ? { hour: '2-digit', minute: '2-digit' }
          : {
              weekday: 'short',
              day: 'numeric',
              month: 'short',
              hour: '2-digit',
              minute: '2-digit',
            },
      )
    );
  }

  protected open(id: string): void {
    this.ref.dismiss();
    void this.router.navigate(['/members', id]);
  }
}

export function openSeenBy(sheet: MatBottomSheet, people: SeenEntry[]): void {
  sheet.open(SeenBySheet, { data: [...people].sort((a, b) => b.at - a.at) });
}
