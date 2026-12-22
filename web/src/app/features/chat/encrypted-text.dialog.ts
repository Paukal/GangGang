import { chatNow } from './chat-clock';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { ChatData, ChatRetryExpired, ChatSessionChanged, type Message } from './chat.data';
import { containsChatKey } from './encrypted-text';
import {
  decryptText,
  encryptText,
  generateChatCode,
  importChatCode,
  MAX_BYTES,
} from './encrypted-text.crypto';

export interface EncryptedTextData {
  channelId: string;
  name: string;
  userId: string;
  message?: Message;
  timer: number | null;
  timerLabel?: string;
  active: () => boolean;
  session: { key: CryptoKey | null; label: string };
}

/** A separate composer. Neither the ordinary draft nor the optimistic outbox sees plaintext. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatButtonModule,
    MatCheckboxModule,
  ],
  template: `
    <h2 mat-dialog-title>Encrypted text</h2>
    <mat-dialog-content translate="no">
      <strong>{{ data.name }}</strong>
      @if (opened(); as text) {
        <div class="revealed" dir="auto">{{ text }}</div>
        <p>Anyone with the shared key can create messages. Verify the sender separately.</p>
      } @else {
        @if (!data.message) {
          <p>Only text sent here is encrypted. The regular message box stays unencrypted.</p>
        }
        @if (saved()) {
          <p>
            Using key
            <b>{{ data.session.label }}</b>
            for this chat.
            @if (!data.message) {
              Create a new key when membership changes.
            }
          </p>
          @if (data.message) {
            <button mat-button type="button" [disabled]="busy()" (click)="switchReadKey()">
              Use a different key
            </button>
          } @else {
            <button mat-button type="button" [disabled]="busy() || !!pending" (click)="forget()">
              Forget key
            </button>
          }
        } @else {
          @if (generated()) {
            <p>
              Save this key now. Share it privately in person or through another encrypted app.
              Never post it in GangGang.
            </p>
            <code>{{ code() }}</code>
            <button type="button" mat-button (click)="copyKey()" [disabled]="busy()">
              {{ copied() ? 'Copied to clipboard' : 'Copy key' }}
            </button>
            <mat-checkbox
              [checked]="confirmed()"
              (change)="confirmed.set($event.checked)"
              [disabled]="busy()"
            >
              I saved the key somewhere safe
            </mat-checkbox>
          } @else {
            <p>
              Paste a key shared privately outside GangGang. Anyone with it can read all texts sent
              with it.
            </p>
            <mat-form-field appearance="outline">
              <mat-label>Chat key</mat-label>
              <input
                matInput
                type="password"
                autocomplete="off"
                spellcheck="false"
                autocapitalize="off"
                [disabled]="busy()"
                [readonly]="!!pending"
                [value]="code()"
                (input)="changeCode($any($event.target).value)"
              />
            </mat-form-field>
            @if (data.message && data.session.key) {
              <button type="button" mat-button [disabled]="busy()" (click)="switchReadKey()">
                Use saved key
              </button>
            } @else if (!data.message && !code()) {
              <button type="button" mat-button [disabled]="busy()" (click)="generate()">
                Create a new key
              </button>
            }
          }
          @if (!data.message) {
            <mat-checkbox
              [checked]="remember()"
              (change)="remember.set($event.checked)"
              [disabled]="busy()"
            >
              Reuse key until I leave this chat
            </mat-checkbox>
          }
        }
        @if (!data.message) {
          <mat-form-field appearance="outline" class="compose">
            <mat-label>Encrypted text</mat-label>
            <textarea
              matInput
              rows="3"
              autocomplete="off"
              spellcheck="false"
              autocorrect="off"
              [disabled]="busy()"
              [readonly]="!!pending"
              [value]="draft()"
              (input)="draft.set($any($event.target).value)"
            ></textarea>
            <mat-hint align="end">{{ bytes() }} / {{ maxBytes }} bytes</mat-hint>
          </mat-form-field>
          @if (data.timerLabel) {
            <p>Disappears after {{ data.timerLabel }}.</p>
          }
          @if (bytes() > maxBytes) {
            <p role="alert">Shorten the message to send it.</p>
          }
        }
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
          {{ data.message ? 'Decrypt' : pending ? 'Retry' : 'Send encrypted' }}
        </button>
      }
    </mat-dialog-actions>
  `,
  styles: `
    mat-form-field,
    mat-checkbox,
    code {
      display: block;
    }
    mat-form-field {
      margin-top: 12px;
    }
    code,
    .revealed {
      padding: 14px;
      border-radius: 12px;
      background: var(--mat-sys-surface-container-highest);
      color: var(--mat-sys-on-surface);
      overflow-wrap: anywhere;
      user-select: text;
    }
    code {
      user-select: all;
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
  private readonly ref = inject<MatDialogRef<EncryptedTextDialog, Message>>(MatDialogRef);
  private readonly chat = inject(ChatData);
  private readonly destroy = inject(DestroyRef);
  protected readonly code = signal('');
  protected readonly generated = signal(false);
  protected readonly saved = signal(!!this.data.session.key);
  protected readonly confirmed = signal(false);
  protected readonly copied = signal(false);
  protected readonly remember = signal(false);
  protected readonly draft = signal('');
  protected readonly opened = signal('');
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly maxBytes = MAX_BYTES;
  protected readonly bytes = computed(() => new TextEncoder().encode(this.draft()).length);
  protected readonly ready = computed(
    () =>
      !this.busy() &&
      (this.saved() || !!this.code().trim()) &&
      (!this.generated() || this.confirmed()) &&
      (!!this.data.message || (!!this.draft().trim() && this.bytes() <= MAX_BYTES)),
  );

  // An ambiguous network failure can be retried with the identical request.
  protected pending?: {
    clientId: string;
    body: string;
    key: CryptoKey;
    retryUntil: number;
  };

  protected changeCode(code: string): void {
    if (this.pending || this.busy()) return;
    this.code.set(code);
    this.error.set('');
  }

  protected forget(): void {
    if (this.pending || this.busy()) return;
    this.data.session.key = null;
    this.data.session.label = '';
    this.saved.set(false);
    this.error.set('');
  }

  protected switchReadKey(): void {
    if (!this.data.message || !this.data.session.key || this.busy()) return;
    this.saved.update((saved) => !saved);
    this.code.set('');
    this.error.set('');
  }

  protected async generate(): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      this.code.set(await generateChatCode(this.data.channelId));
      this.generated.set(true);
    } catch {
      this.error.set('Cannot create a key. Use a secure browser connection.');
    } finally {
      this.busy.set(false);
    }
  }

  protected async copyKey(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.code());
      this.copied.set(true);
    } catch {
      this.error.set('Select the key and copy it manually.');
    }
  }

  protected async submit(): Promise<void> {
    if (!this.ready() || !this.data.active()) return;
    this.error.set('');
    this.busy.set(true);
    this.ref.disableClose = true;
    const { channelId, userId, message, session, timer } = this.data;
    let sending = false;
    try {
      const savedKey = this.saved() ? session.key : null;
      const key = this.pending?.key ?? savedKey ?? (await importChatCode(channelId, this.code()));
      if (message) {
        const text = await decryptText(key, message);
        if (!this.data.active() || this.destroy.destroyed) return;
        this.opened.set(text);
        this.code.set('');
      } else {
        const text = this.draft();
        if (containsChatKey(text)) {
          this.error.set('Share keys outside GangGang.');
          return;
        }
        if (!this.pending) {
          const clientId = crypto.randomUUID();
          const body = await encryptText(
            key,
            { channel_id: channelId, sender_id: userId, client_id: clientId },
            text,
          );
          // After a timed row is deleted the server can no longer deduplicate a retry.
          // Bound retries by the timer or the 24-hour private chat lifetime.
          const retryUntil = chatNow() + (timer ?? 86400) * 1000;
          this.pending = { clientId, body, key, retryUntil };
        } else if (chatNow() >= this.pending.retryUntil) {
          this.error.set('Retry expired. Close this dialog and start a new message to send again.');
          return;
        }
        if (!this.data.active() || this.destroy.destroyed) return;
        sending = true;
        const saved = await this.chat.send(
          userId,
          channelId,
          this.pending.body,
          this.pending.clientId,
          [],
          [],
          false,
          null,
          timer,
          this.pending.retryUntil,
        );
        if (!this.data.active() || this.destroy.destroyed) return;
        if (this.remember()) {
          session.label = this.code().trim().split('.').at(-1)!;
          session.key = key;
        }
        this.ref.close(saved);
      }
    } catch (error) {
      this.error.set(
        error instanceof ChatSessionChanged || error instanceof ChatRetryExpired
          ? error.message
          : sending
            ? 'Delivery unconfirmed. Retry this message or cancel to start a new one.'
            : message
              ? 'Cannot verify this text. Check the key and try again.'
              : 'Cannot encrypt. Check the chat key and your browser connection.',
      );
    } finally {
      this.ref.disableClose = false;
      this.busy.set(false);
    }
  }
}
