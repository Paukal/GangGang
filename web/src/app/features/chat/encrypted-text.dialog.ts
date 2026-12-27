import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import type { Message } from './chat.data';
import { decryptText, importChatCode } from './encrypted-text.crypto';

export interface EncryptedTextData {
  name: string;
  message: Message;
  active: () => boolean;
}

/** Read-only access to historical shared-key messages. New posts always use the main composer. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatDialogModule, MatFormFieldModule, MatInputModule, MatButtonModule],
  template: `
    <h2 mat-dialog-title>Earlier encrypted text</h2>
    <mat-dialog-content translate="no">
      <strong>{{ data.name }}</strong>
      @if (opened(); as text) {
        <div class="revealed" dir="auto">{{ text }}</div>
        <p>Anyone with the shared key could create these messages. Verify the sender separately.</p>
      } @else {
        <p>
          Enter the original shared key for this message. New messages are encrypted automatically.
        </p>
        <mat-form-field appearance="outline">
          <mat-label>Shared chat key</mat-label>
          <input
            matInput
            type="password"
            autocomplete="off"
            spellcheck="false"
            autocapitalize="off"
            [disabled]="busy()"
            [value]="code()"
            (input)="changeCode($any($event.target).value)"
          />
        </mat-form-field>
        @if (error()) {
          <p role="alert">{{ error() }}</p>
        }
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button mat-dialog-close [disabled]="busy()">
        {{ opened() ? 'Close' : 'Cancel' }}
      </button>
      @if (!opened()) {
        <button mat-flat-button type="button" (click)="submit()" [disabled]="!ready()">
          Decrypt
        </button>
      }
    </mat-dialog-actions>
  `,
  styles: `
    mat-form-field {
      display: block;
      margin-top: 12px;
    }
    .revealed {
      padding: 14px;
      border-radius: 12px;
      background: var(--mat-sys-surface-container-highest);
      color: var(--mat-sys-on-surface);
      overflow-wrap: anywhere;
      user-select: text;
    }
    .revealed {
      margin-top: 16px;
      white-space: pre-wrap;
    }
    [role='alert'] {
      color: var(--mat-sys-error);
    }
    strong {
      overflow-wrap: anywhere;
    }
  `,
})
export class EncryptedTextDialog {
  protected readonly data = inject<EncryptedTextData>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<EncryptedTextDialog>);
  private readonly destroy = inject(DestroyRef);
  protected readonly code = signal('');
  protected readonly opened = signal('');
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly ready = computed(() => !this.busy() && !!this.code().trim() && !this.opened());

  protected changeCode(code: string): void {
    if (this.busy()) return;
    this.code.set(code);
    this.error.set('');
  }

  protected async submit(): Promise<void> {
    if (!this.ready() || !this.data.active()) return;
    this.error.set('');
    this.busy.set(true);
    this.ref.disableClose = true;
    try {
      const row = this.data.message;
      const key = await importChatCode(row.channel_id, this.code());
      const text = await decryptText(key, row);
      if (!this.data.active() || this.destroy.destroyed) return;
      this.opened.set(text);
      this.code.set('');
    } catch {
      this.error.set('Cannot verify this text. Check the key and try again.');
    } finally {
      this.ref.disableClose = false;
      this.busy.set(false);
    }
  }
}
