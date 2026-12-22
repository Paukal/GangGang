import { ChangeDetectionStrategy, Component, inject, signal, effect } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { NotifyService } from '../../core/notify.service';
import { ChatData, type Message } from './chat.data';
import { containsChatKey, isEncryptedText } from './encrypted-text';
import { SealedChatService, isSealed } from './sealed-chat.service';

export interface EditData {
  row: Message;
  user: string;
  body: string;
  hasFiles: boolean;
  active: () => boolean;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, MatDialogModule, MatFormFieldModule, MatInputModule, MatButtonModule],
  template: `
    <h2 mat-dialog-title>Edit message</h2>
    <mat-dialog-content>
      <mat-form-field style="width: 100%">
        <mat-label>{{ data.hasFiles ? 'Caption' : 'Message' }}</mat-label>
        <textarea
          matInput
          rows="4"
          maxlength="4000"
          autocomplete="off"
          spellcheck="false"
          [disabled]="saving()"
          [ngModel]="text()"
          (ngModelChange)="text.set($event)"
        ></textarea>
      </mat-form-field>
      @if (encrypted) {
        <p>Only original recipients still in the chat can read this edit.</p>
      } @else {
        <p>This earlier message and its edit history are unencrypted.</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button mat-dialog-close [disabled]="saving()">Cancel</button>
      <button
        mat-flat-button
        (click)="save()"
        [disabled]="saving() || (!text().trim() && !data.hasFiles) || text().trim() === data.body"
      >
        {{ encrypted ? 'Save edit' : 'Save unencrypted edit' }}
      </button>
    </mat-dialog-actions>
  `,
})
export class EditMessageDialog {
  protected readonly data = inject<EditData>(MAT_DIALOG_DATA);
  protected readonly encrypted = isSealed(this.data.row);
  protected readonly text = signal(this.data.body);
  protected readonly saving = signal(false);
  private readonly ref = inject(MatDialogRef<EditMessageDialog, Message>);
  private readonly chat = inject(ChatData);
  private readonly secure = inject(SealedChatService);
  private readonly notify = inject(NotifyService);
  constructor() {
    effect(() => {
      if (!this.data.active()) this.ref.close();
    });
  }

  protected async save() {
    const { user, row, active } = this.data;
    const body = this.text().trim();
    if (!active() || this.saving() || (!body && !this.data.hasFiles)) return;
    if (containsChatKey(body) || isEncryptedText(body)) {
      this.notify.error(null, 'Keep recovery codes and keys outside chat.');
      return;
    }
    this.saving.set(true);
    this.ref.disableClose = true;
    try {
      const updated = this.encrypted
        ? await this.secure.revise(user, row, body, active)
        : await this.chat.edit(user, row.id, body);
      if (active()) this.ref.close(updated);
    } catch (e) {
      if (active())
        this.notify.error(
          null,
          (e as { code?: string })?.code === 'P7503'
            ? 'Someone edited this message. Reopen it to see the latest version.'
            : 'Could not save this edit. Check your connection and chat keys.',
        );
    } finally {
      this.saving.set(false);
      this.ref.disableClose = false;
    }
  }
}
