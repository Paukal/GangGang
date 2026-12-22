import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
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
import { hasLegacyOutbox } from './chat-storage';
import type { Channel } from './chat.data';
import { ChannelEncryptionSettings } from './channel-encryption-settings';
import { RecoveryKeyChanged, SealedChatService, type KeyStatus } from './sealed-chat.service';

export interface ChatKeysData {
  user: string;
  /** Outside a chat, only show the recovery reminder for this browser. */
  channel: string | null;
  details?: Channel;
  modeChanged?: (required: boolean) => void;
  nameOf?: (user: string) => string;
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
          @if (keys.recoveryPending) {
            <h3>Save your recovery code</h3>
            <p>
              Save the code in a password manager before you change phones or clear this browser.
              Without it, you could lose access to your chats. New devices won’t have your earlier
              forward-secret messages.
            </p>
            @if (revealedCode(); as code) {
              <p>Keep your recovery code private.</p>
              <code>{{ code }}</code>
              <mat-checkbox
                [checked]="recoverySaved()"
                (change)="recoverySaved.set($event.checked)"
                [disabled]="busy()"
              >
                I saved my recovery code
              </mat-checkbox>
              <div class="actions">
                <button mat-button type="button" (click)="hideRecovery()" [disabled]="busy()">
                  Hide code
                </button>
                <button
                  mat-flat-button
                  type="button"
                  (click)="finishRecovery()"
                  [disabled]="busy() || !recoverySaved()"
                >
                  Done
                </button>
              </div>
            } @else {
              <button mat-button type="button" (click)="showRecovery()" [disabled]="busy()">
                Show recovery code
              </button>
            }
          }
          @if (data.channel) {
            @if (keys.fingerprint; as fingerprint) {
              <h3>Your fingerprint</h3>
              <code>{{ fingerprint }}</code>
            }
            <button
              mat-button
              type="button"
              (click)="prepareKey(true)"
              [disabled]="busy() || !!revealedCode()"
            >
              Replace chat key
            </button>
          }
        } @else if (keys.setupPending) {
          <h3>Finish setting up chat</h3>
          <p>
            Your key is saved on this browser. Refresh when you’re online to confirm setup and save
            your recovery code.
          </p>
        } @else if (keys.registered) {
          <h3>Restore your chat key on this device</h3>
          <p>
            Enter the recovery code you saved when you set up your chat key. Messages protected by
            one-use keys stay on the devices that received them.
          </p>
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
                <strong>{{ data.nameOf?.(peer.user) }}</strong>
                @if (peer.needsDevice) {
                  <p class="peer-state">
                    Needs to reopen GG with chat keys · Can’t read new messages
                  </p>
                }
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
        <button
          mat-button
          type="button"
          (click)="forgetKey()"
          [disabled]="busy() || !!revealedCode()"
        >
          Forget keys on this device
        </button>
      }
      @if (error(); as message) {
        <p role="alert">{{ message }}</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      @if (data.channel && !prepared()) {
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
  protected readonly recoverySaved = signal(false);
  private readonly disclosure = signal<{
    code: string;
    keyRevision: number;
    recoveryRevision: number;
  } | null>(null);
  protected readonly revealedCode = computed(() => {
    const item = this.disclosure();
    return this.data.active() &&
      item &&
      item.keyRevision === this.sealed.revision() &&
      item.recoveryRevision === this.sealed.recoveryRevision()
      ? item.code
      : null;
  });

  constructor() {
    this.ref
      .beforeClosed()
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.hideRecovery());
    this.destroy.onDestroy(() => this.hideRecovery());
    let seenKeyRevision = this.sealed.revision();
    let seenRecoveryRevision = this.sealed.recoveryRevision();
    effect(() => {
      const active = this.active();
      const keyRevision = this.sealed.revision();
      const recoveryRevision = this.sealed.recoveryRevision();
      const busy = this.busy();
      const current = this.revealedCode();
      untracked(() => {
        if (!current && this.disclosure()) this.hideRecovery();
        if (
          !active ||
          busy ||
          (keyRevision === seenKeyRevision && recoveryRevision === seenRecoveryRevision)
        )
          return;
        if (keyRevision !== seenKeyRevision) {
          this.prepared.set(null);
          this.savedCode.set(false);
          this.recoveryCode.reset();
        }
        seenKeyRevision = keyRevision;
        seenRecoveryRevision = recoveryRevision;
        void this.refresh();
      });
    });
    void this.refresh();
  }

  protected async refresh(): Promise<void> {
    await this.perform(async () => {
      if (this.status()?.setupPending)
        await this.sealed.ensureChatKey(this.data.user).catch(() => {});
      await this.loadStatus();
    }, 'Could not load chat keys. Try refreshing.');
  }

  protected async prepareKey(replacing: boolean): Promise<void> {
    const status = this.status();
    if (
      !status ||
      status.registered !== replacing ||
      (replacing && !status.unlocked) ||
      this.prepared() ||
      this.revealedCode()
    )
      return;
    await this.perform(async () => {
      if (replacing) {
        const confirmed = await confirmAction(this.dialog, {
          title: 'Replace your chat key?',
          message:
            'Your old key will stop working for future messages. Only devices that still have the previous key can read earlier messages. Members will need to verify your new fingerprint.' +
            (status.recoveryPending
              ? ' This also removes the unsaved recovery code for your old key.'
              : ''),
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
    const channel = this.data.channel;
    if (!channel) return;
    const { user, fingerprint } = peer;
    await this.perform(async () => {
      this.checking.set(null);
      await this.sealed.verify(this.data.user, user, fingerprint, channel);
      if (this.active()) await this.loadStatus();
    }, 'Could not verify this fingerprint. Refresh and compare it again.');
  }

  protected async forgetKey(): Promise<void> {
    if (!this.hasLocalKeys() || this.prepared() || this.revealedCode()) return;
    await this.perform(async () => {
      const confirmed = await confirmAction(this.dialog, {
        title: 'Forget chat keys on this device?',
        message:
          'This erases your chat keys and earlier unencrypted drafts on this browser. Older keys cannot be recovered. You may lose access to unread messages on this device. You’ll need your saved recovery code to restore your current key here. If you lose both the code and your last device key, you cannot restore or replace the key.' +
          (hasLegacyOutbox(this.data.user)
            ? ' Unsent messages from older versions stay unencrypted on this browser until you send or discard them.'
            : '') +
          (this.status()?.recoveryPending || this.status()?.setupPending || !this.status()
            ? ' Your recovery code is still unsaved on this browser. Forgetting the keys also erases this copy of the code.'
            : ''),
        confirmLabel: 'Forget keys',
        destructive: true,
      });
      if (!this.active() || !confirmed) return;
      await this.sealed.forget(this.data.user);
      if (this.active()) {
        this.hasLocalKeys.set(false);
        await this.loadStatus();
      }
    }, 'Some keys or unencrypted drafts may remain. Clear site data in your browser settings.');
  }

  private async loadStatus(): Promise<void> {
    this.hideRecovery();
    this.checking.set(null);
    this.status.set(null);
    if (!this.data.channel) {
      const fingerprint = await this.sealed.localRecoveryPrint(this.data.user);
      if (!this.active()) return;
      if (!fingerprint) {
        this.ref.close();
        return;
      }
      this.status.set({
        registered: true,
        unlocked: true,
        expected: fingerprint,
        fingerprint,
        peers: [],
        recoveryPending: true,
      });
      return;
    }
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
    if (busy) this.hideRecovery();
    this.modeBusy.set(busy);
    this.ref.disableClose = this.busy();
  }

  protected hideRecovery(): void {
    this.disclosure.set(null);
    this.recoverySaved.set(false);
  }

  protected async showRecovery(): Promise<void> {
    const keys = this.status();
    const print = keys?.fingerprint;
    if (!keys?.unlocked || !keys.recoveryPending || !print) return;
    await this.perform(async () => {
      const keyRevision = this.sealed.revision();
      const recoveryRevision = this.sealed.recoveryRevision();
      const code = await this.sealed.revealRecovery(this.data.user, print);
      if (
        this.active() &&
        this.status() === keys &&
        this.sealed.revision() === keyRevision &&
        this.sealed.recoveryRevision() === recoveryRevision
      )
        this.disclosure.set({ code, keyRevision, recoveryRevision });
    }, 'Connect to the internet to check your current key and try again.');
  }

  protected async finishRecovery(): Promise<void> {
    const keys = this.status();
    const print = keys?.fingerprint;
    if (!keys?.recoveryPending || !print || !this.revealedCode() || !this.recoverySaved()) return;
    await this.perform(async () => {
      const keyRevision = this.sealed.revision();
      await this.sealed.confirmRecovery(this.data.user, print);
      if (!this.data.channel) {
        this.ref.close();
        return;
      }
      if (this.active() && this.status() === keys && this.sealed.revision() === keyRevision)
        this.status.set({ ...keys, recoveryPending: false });
    }, 'Could not confirm the code was saved. Keep your recovery code and try again.');
  }

  private async perform(operation: () => Promise<void>, error: string): Promise<void> {
    if (this.busy() || !this.active()) return;
    this.hideRecovery();
    this.keysBusy.set(true);
    this.error.set('');
    this.ref.disableClose = true;
    try {
      await operation();
    } catch (e) {
      if (this.active())
        this.error.set(
          e instanceof RecoveryKeyChanged
            ? 'Your chat key changed. Use the recovery code from the device where you replaced it.'
            : error,
        );
    } finally {
      this.keysBusy.set(false);
      this.ref.disableClose = this.busy();
    }
  }

  private active(): boolean {
    if (this.destroy.destroyed || this.ref.getState() !== MatDialogState.OPEN) return false;
    if (this.data.active()) return true;
    this.prepared.set(null);
    this.hideRecovery();
    this.recoveryCode.reset();
    this.ref.close();
    return false;
  }
}
