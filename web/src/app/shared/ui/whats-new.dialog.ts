import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import type { ChangelogEntry } from '../../core/version.service';

/** "What's new in 4.1.0": changelog lines of one or more versions, newest first. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatDialogModule, MatButtonModule],
  template: `
    <h2 mat-dialog-title>What's new in {{ entries[0].version }}</h2>
    <mat-dialog-content>
      @for (e of entries; track e.version) {
        @if (entries.length > 1) {
          <h3>
            {{ e.version }}
            @if (e.date) {
              · {{ date(e.date) }}
            }
          </h3>
        }
        <ul>
          @for (item of e.items; track $index) {
            <li>{{ item }}</li>
          }
        </ul>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-flat-button type="button" mat-dialog-close>Nice</button>
    </mat-dialog-actions>
  `,
  styles: `
    h3 {
      margin: 12px 0 4px;
      font: var(--mat-sys-title-small);
      color: var(--mat-sys-primary);
    }
    ul {
      margin: 0;
      padding-inline-start: 20px;
      display: grid;
      gap: 8px;
    }
  `,
})
export class WhatsNewDialog {
  protected readonly entries = inject<ChangelogEntry[]>(MAT_DIALOG_DATA);

  protected date(iso: string): string {
    return new Date(`${iso}T12:00:00`).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
    });
  }
}
