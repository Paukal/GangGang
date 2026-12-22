import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import {
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogModule,
  MatDialogRef,
  MatDialogState,
} from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { confirmAction } from '../../shared/ui/confirm-dialog';
import type { Channel } from './chat.data';
import { ChannelEncryptionSettings } from './channel-encryption-settings';
import { SealedChatService, type KeyStatus } from './sealed-chat.service';

export interface ChatKeysData {
  user: string;
  channel: string;
  details?: Channel;
  modeChanged?: (required: boolean) => void;
  nameOf: (user: string) => string;
  active: () => boolean;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ChannelEncryptionSettings,
    MatButtonModule,
    MatCheckboxModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    ReactiveFormsModule,
  ],
  template: `
    <h2 mat-dialog-title>Chat keys</h2>
    <mat-dialog-content translate="no">
      @if (prepared(); as key) {
        <p>Save this recovery code somewhere safe before continuing. Never share it with anyone.</p>
        <p>Use it to restore your chat key on another device or after clearing browser data.</p>
        <code>{{ key.code }}</code>
        <mat-checkbox
          [checked]="savedCode()"
          (change)="savedCode.set($event.checked)"
          [disabled]="busy()"
        >
          I saved my recovery code
        </mat-checkbox>
        <div class="actions">
          <button mat-button type="button" (click)="discardKey()" [disabled]="busy()">Back</button>
          <button
            mat-flat-button
            type="button"
            (click)="saveKey()"
            [disabled]="busy() || !savedCode()"
          >
            {{ key.replacing ? 'Replace chat key' : 'Register chat key' }}
          </button>
        </div>
      } @else if (status(); as keys) {
        @if (keys.unlocked) {
          @if (keys.fingerprint; as fingerprint) {
            <h3>Your fingerprint</h3>
            <code>{{ fingerprint }}</code>
          }
          <button mat-button type="button" (click)="prepareKey(true)" [disabled]="busy()">
            Replace chat key
          </button>
        } @else if (keys.registered) {
          <h3>Restore your chat key on this device</h3>
          <p>Enter the recovery code you saved when you set up your chat key.</p>
          <form [formGroup]="restoreForm" (ngSubmit)="restoreKey()">
            <mat-form-field appearance="outline" subscriptSizing="dynamic">
              <mat-label>Recovery code</mat-label>
              <input
                matInput
                type="password"
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
                formControlName="code"
                [readonly]="busy()"
              />
            </mat-form-field>
            <div class="actions">
              <button
                mat-flat-button
                type="submit"
                [disabled]="busy() || !recoveryCode.value.trim()"
              >
                Restore chat key
              </button>
            </div>
          </form>
          <p>
            Lost your code? Replace the key on a device that still has it. Signing in alone cannot
            replace a key.
          </p>
        } @else {
          <p>Set up a chat key for your account.</p>
          <button mat-flat-button type="button" (click)="prepareKey(false)" [disabled]="busy()">
            Create chat key
          </button>
        }

        @if (keys.peers.length) {
          <h3>Chat members</h3>
          @if (keys.unlocked) {
            <p>
              You can send before verifying. Compare fingerprints outside GangGang to confirm who
              owns each key. Verification covers all chats on this browser. Check any changed key
              before sending again.
            </p>
          }
          <ul class="peers">
            @for (peer of keys.peers; track peer.user) {
              <li>
                <strong>{{ data.nameOf(peer.user) }}</strong>
                @if (peer.fingerprint; as fingerprint) {
                  <code>{{ fingerprint }}</code>
                  @if (peer.verified && !peer.changed) {
                    <p class="peer-state">Verified</p>
                  } @else {
                    <p class="peer-state">
                      {{ peer.changed ? 'Key changed · Verify before sending' : 'Unverified' }}
                    </p>
                    @if (keys.unlocked) {
                      @if (checking() === peer) {
                        <div class="actions">
                          <button
                            mat-button
                            type="button"
                            (click)="checking.set(null)"
                            [disabled]="busy()"
                          >
                            Cancel
                          </button>
                          <button
                            mat-flat-button
                            type="button"
                            (click)="verifyPeer()"
                            [disabled]="busy()"
                          >
                            I compared and it matches
                          </button>
                        </div>
                      } @else {
                        <button
                          mat-button
                          type="button"
                          (click)="checking.set(peer)"
                          [disabled]="busy()"
                        >
                          Verify fingerprint
                        </button>
                      }
                    }
                  }
                } @else {
                  <p class="peer-state">No key yet · Can’t read new messages</p>
                }
              </li>
            }
          </ul>
        }
      } @else if (busy()) {
        <p role="status">Loading chat keys…</p>
      }
      @if (!prepared() && details(); as channel) {
        <app-channel-encryption-settings
          [channel]="channel"
          [disabled]="keysBusy()"
          (modeChanged)="saveMode($event)"
          (busyChanged)="setModeBusy($event)"
        />
      }
      @if (hasLocalKeys() && !prepared()) {
        <button mat-button type="button" (click)="forgetKey()" [disabled]="busy()">
          Forget keys on this device
        </button>
      }
      @if (error(); as message) {
        <p role="alert">{{ message }}</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      @if (!prepared()) {
        <button mat-button type="button" (click)="refresh()" [disabled]="busy()">Refresh</button>
      }
      <button mat-button type="button" mat-dialog-close [disabled]="busy()">Close</button>
    </mat-dialog-actions>
  `,
  styles: `
    h3 {
      margin-block: 16px 8px;
      font: var(--mat-sys-title-small);
    }
    p {
      margin-block: 8px;
    }
    mat-form-field {
      inline-size: 100%;
      margin-block: 8px;
    }
    code {
      display: block;
      margin-block: 4px;
      padding: 8px 12px;
      border-radius: 8px;
      background: var(--mat-sys-surface-container-highest);
      color: var(--mat-sys-on-surface);
      overflow-wrap: anywhere;
      user-select: all;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-block: 8px;
    }
    .peers {
      list-style: none;
      margin: 0;
      padding: 0;
    }
    .peers li {
      border-block-start: 1px solid var(--mat-sys-outline-variant);
      padding-block: 8px;
      overflow-wrap: anywhere;
    }
    .peer-state {
      font: var(--mat-sys-body-small);
    }
    [role='alert'] {
      color: var(--mat-sys-error);
    }
  `,
})
export class ChatKeysDialog {
  protected readonly data = inject<ChatKeysData>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<ChatKeysDialog>);
  private readonly dialog = inject(MatDialog);
  private readonly sealed = inject(SealedChatService);
  private readonly destroy = inject(DestroyRef);

  protected readonly status = signal<KeyStatus | null>(null);
  protected readonly hasLocalKeys = signal(false);
  protected readonly details = signal(this.data.details);
  protected readonly keysBusy = signal(false);
  private readonly modeBusy = signal(false);
  protected readonly busy = computed(() => this.keysBusy() || this.modeBusy());
  protected readonly error = signal('');
  protected readonly prepared = signal<{
    code: string;
    save: () => Promise<void>;
    replacing: boolean;
  } | null>(null);
  protected readonly savedCode = signal(false);
  protected readonly recoveryCode = new FormControl('', { nonNullable: true });
  protected readonly restoreForm = new FormGroup({ code: this.recoveryCode });
  protected readonly checking = signal<KeyStatus['peers'][number] | null>(null);

  constructor() {
    effect(() => {
      this.active();
    });
    void this.refresh();
  }

  protected async refresh(): Promise<void> {
    await this.perform(() => this.loadStatus(), 'Could not load chat keys. Try refreshing.');
  }

  protected async prepareKey(replacing: boolean): Promise<void> {
    const status = this.status();
    if (
      !status ||
      status.registered !== replacing ||
      (replacing && !status.unlocked) ||
      this.prepared()
    )
      return;
    await this.perform(async () => {
      if (replacing) {
        const confirmed = await confirmAction(this.dialog, {
          title: 'Replace your chat key?',
          message:
            'Your old key will stop working for future messages. Only devices that still have the previous key can read earlier messages. Members will need to verify your new fingerprint.',
          confirmLabel: 'Create a replacement',
          destructive: true,
        });
        if (!this.active() || !confirmed) return;
      }
      const key = await this.sealed.prepare(this.data.user, status.expected);
      if (!this.active()) return;
      this.recoveryCode.reset();
      this.savedCode.set(false);
      this.prepared.set({ ...key, replacing });
    }, 'Could not create a chat key. Try again.');
  }

  protected discardKey(): void {
    if (this.busy() || !this.active()) return;
    this.prepared.set(null);
    this.savedCode.set(false);
    void this.refresh();
  }

  protected async saveKey(): Promise<void> {
    const key = this.prepared();
    if (!key || !this.savedCode()) return;
    await this.perform(async () => {
      await key.save();
      if (!this.active()) return;
      this.prepared.set(null);
      this.savedCode.set(false);
      await this.loadStatus();
    }, 'Could not confirm your chat key was saved. Keep your recovery code. Try saving again or go back to check your chat key status.');
  }

  protected async restoreKey(): Promise<void> {
    const code = this.recoveryCode.value.trim();
    const status = this.status();
    if (!code || !status?.registered || status.unlocked || this.prepared()) return;
    await this.perform(async () => {
      await this.sealed.restore(this.data.user, code);
      if (!this.active()) return;
      this.recoveryCode.reset();
      await this.loadStatus();
    }, 'Could not restore your chat key. Check your recovery code and try again.');
  }

  protected async verifyPeer(): Promise<void> {
    const status = this.status();
    const peer = this.checking();
    if (!status?.unlocked || !peer?.fingerprint || !status.peers.includes(peer)) return;
    const { user, fingerprint } = peer;
    await this.perform(async () => {
      this.checking.set(null);
      await this.sealed.verify(this.data.user, user, fingerprint, this.data.channel);
      if (this.active()) await this.loadStatus();
    }, 'Could not verify this fingerprint. Refresh and compare it again.');
  }

  protected async forgetKey(): Promise<void> {
    if (!this.hasLocalKeys() || this.prepared()) return;
    await this.perform(async () => {
      const confirmed = await confirmAction(this.dialog, {
        title: 'Forget chat keys on this device?',
        message:
          'This erases your chat keys and earlier unencrypted drafts on this browser. Older keys cannot be recovered. You’ll need your saved recovery code to restore your current key here. If you lose both the code and your last device key, you cannot restore or replace the key.',
        confirmLabel: 'Forget keys',
        destructive: true,
      });
      if (!this.active() || !confirmed) return;
      await this.sealed.forget(this.data.user);
      if (this.active()) {
        this.hasLocalKeys.set(false);
        await this.loadStatus();
      }
    }, 'Could not forget the chat keys on this device. Try again.');
  }

  private async loadStatus(): Promise<void> {
    this.checking.set(null);
    this.status.set(null);
    // Local erasure remains available if the published identity changed or the server is offline.
    const hasLocalKeys = await this.sealed.hasLocalKeys(this.data.user).catch(() => false);
    if (!this.active()) return;
    this.hasLocalKeys.set(hasLocalKeys);
    try {
      const status = await this.sealed.inspect(this.data.user, this.data.channel);
      if (this.active()) this.status.set(status);
    } catch {
      if (this.active()) this.error.set('Could not load chat keys. Try refreshing.');
    }
  }

  protected saveMode(required: boolean): void {
    if (!this.active()) return;
    this.details.update((channel) => (channel ? { ...channel, sealed_only: required } : channel));
    this.data.modeChanged?.(required);
  }

  protected setModeBusy(busy: boolean): void {
    this.modeBusy.set(busy);
    this.ref.disableClose = this.busy();
  }

  private async perform(operation: () => Promise<void>, error: string): Promise<void> {
    if (this.busy() || !this.active()) return;
    this.keysBusy.set(true);
    this.error.set('');
    this.ref.disableClose = true;
    try {
      await operation();
    } catch {
      if (this.active()) this.error.set(error);
    } finally {
      this.keysBusy.set(false);
      this.ref.disableClose = this.busy();
    }
  }

  private active(): boolean {
    if (this.destroy.destroyed || this.ref.getState() !== MatDialogState.OPEN) return false;
    if (this.data.active()) return true;
    this.prepared.set(null);
    this.recoveryCode.reset();
    this.ref.close();
    return false;
  }
}
