import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { formatClubInstant } from '../../shared/time/club-time';
import { ChatData } from './chat.data';

interface EditHistoryData {
  messageId: string;
  body: string;
  editedAt: string;
}

/** "edited" tapped: the message's earlier versions, oldest first, then the current text. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatDialogModule, MatButtonModule],
  template: `
    <h2 mat-dialog-title>Edit history</h2>
    <mat-dialog-content>
      @if (versions(); as list) {
        <ol>
          @for (v of list; track $index; let last = $last) {
            <li [class.now]="last">
              <span class="label">{{ last ? 'Now' : 'Before' }} · {{ when(v.edited_at) }}</span>
              <span class="body">{{ v.body || '(no text)' }}</span>
            </li>
          }
        </ol>
      } @else {
        <p class="muted">Loading…</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button mat-dialog-close type="button">Close</button>
    </mat-dialog-actions>
  `,
  styles: `
    ol {
      margin: 0;
      padding: 0;
      list-style: none;
      display: grid;
      gap: 12px;
    }
    li {
      display: grid;
      gap: 2px;
      padding: 8px 12px;
      border-radius: 12px;
      background: var(--mat-sys-surface-container);
      color: var(--mat-sys-on-surface-variant);
    }
    li.now {
      background: var(--mat-sys-secondary-container);
      color: var(--mat-sys-on-secondary-container);
    }
    .label {
      font: var(--mat-sys-label-small);
    }
    .body {
      font: var(--mat-sys-body-medium);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .muted {
      color: var(--mat-sys-on-surface-variant);
    }
  `,
})
export class EditHistoryDialog {
  private readonly data = inject<EditHistoryData>(MAT_DIALOG_DATA);
  private readonly chat = inject(ChatData);
  protected readonly versions = signal<{ body: string; edited_at: string }[] | null>(null);

  constructor() {
    void this.chat
      .editHistory(this.data.messageId)
      .catch(() => [])
      .then((list) => {
        // Each saved version was replaced at its edited_at; show when each text was written.
        const out: { body: string; edited_at: string }[] = [];
        list.forEach((v, i) =>
          out.push({ body: v.body, edited_at: i ? list[i - 1].edited_at : '' }),
        );
        out.push({ body: this.data.body, edited_at: this.data.editedAt });
        this.versions.set(out);
      });
  }

  protected when(iso: string): string {
    if (!iso) return 'first version';
    return formatClubInstant(iso, {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
}

export function openEditHistory(dialog: MatDialog, data: EditHistoryData): void {
  dialog.open(EditHistoryDialog, { data, width: '420px', maxWidth: '92vw' });
}
