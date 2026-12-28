import {
  usePasskey,
  passkeySupported,
  UnsupportedPasskey,
  type HistoryBackup,
} from './history.crypto';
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
import { NotifyService } from '../../core/notify.service';
import { confirmAction } from '../../shared/ui/confirm-dialog';
import { hasLegacyOutbox } from './chat-storage';
import {
  canReceive,
  RecoveryKeyChanged,
  SealedChatService,
  type KeyStatus,
} from './sealed-chat.service';

export interface ChatKeysData {
  user: string;
  /** Home and sign-out show only account backup and recovery controls. */
  channel: string | null;
  nameOf?: (user: string) => string;
  active: () => boolean;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatButtonModule,
    MatCheckboxModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    ReactiveFormsModule,
  ],
  template: `
    <h2 mat-dialog-title>
      {{
        needsRestore() ? 'Restore chats' : data.channel ? 'Encrypted chat backup' : 'Chat backup'
      }}
    </h2>
    <mat-dialog-content translate="no">
      @if (error(); as message) {
        <p role="alert">{{ message }}</p>
      }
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
        @if (keys.unlocked && changedKeys()) {
          <p role="alert">
            A member’s chat key changed. Compare fingerprints below before sending again.
          </p>
        }
        @if (keys.unlocked && unavailable().length) {
          <p>
            @if (unavailable().length > 3) {
              <strong>{{ unavailable().length }} members can’t read new messages.</strong>
            } @else {
              <strong>{{ unavailableNames() }}</strong>
              can’t read new messages.
            }
            Ask them to open GangGang on a device with access to their chats.
          </p>
        }
        @if (keys.registered && !keys.setupPending) {
          @if (backup() === undefined) {
            <p>Backup status unavailable. Refresh to try again.</p>
          } @else if (backup() && keys.archiveUnlocked) {
            <p>Passkey backup is on. Restore chats with your passkey or saved recovery code.</p>
            @if (progress(); as state) {
              @switch (state) {
                @case ('saving') {
                  <p role="status">Saving earlier messages… Keep GangGang open.</p>
                }
                @case ('saved') {
                  <p role="status">Earlier eligible messages backed up.</p>
                }
                @case ('partial') {
                  <p>
                    Some messages couldn’t be opened here. Try again on the device that received
                    them.
                  </p>
                }
                @case ('failed') {
                  <p>Couldn’t finish saving earlier messages. Try again online.</p>
                }
              }
            }
            @if (progress() === 'failed' || progress() === 'partial') {
              <button mat-button type="button" [disabled]="busy()" (click)="sync()">
                Back up earlier messages
              </button>
            }
          } @else if (backup()) {
            @if (supported) {
              <p>Use your GangGang passkey to restore backed-up messages on this device.</p>
              <button mat-flat-button type="button" [disabled]="busy()" (click)="passkey()">
                Restore with a passkey
              </button>
            } @else {
              <p>Passkeys aren’t available here. Use your recovery code.</p>
            }
          } @else if (keys.unlocked) {
            <p>
              Back up chats so you can restore them on another device with your passkey or saved
              recovery code. Timed messages, locations and disappearing photos stay out.
            </p>
            @if (supported) {
              @if (!keys.recoveryPending) {
                <p>Enter your saved recovery code once to link this key.</p>
                <mat-form-field appearance="outline" subscriptSizing="dynamic">
                  <mat-label>Saved recovery code</mat-label>
                  <input
                    matInput
                    type="password"
                    autocomplete="off"
                    autocapitalize="off"
                    spellcheck="false"
                    [formControl]="recoveryCode"
                    [readonly]="busy()"
                  />
                </mat-form-field>
              }
              @if (!keys.recoveryPending && !validatedCode()) {
                <button
                  mat-flat-button
                  type="button"
                  [disabled]="busy() || !recoveryCode.value.trim()"
                  (click)="validateCode()"
                >
                  Continue
                </button>
              } @else {
                <button mat-flat-button type="button" [disabled]="busy()" (click)="passkey()">
                  Back up with a passkey
                </button>
              }
            } @else {
              <p>Passkeys aren’t available here. Keep a copy of your recovery code.</p>
            }
          }
        }
        @if (keys.unlocked && keys.recoveryPending) {
          @if (revealedCode(); as code) {
            <h3>Recovery code</h3>
            <p>
              Save this code in a password manager in case you lose access to your passkey or this
              browser. Never share it.
            </p>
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
        @if (keys.setupPending) {
          <h3>Finish setting up chat</h3>
          <p>
            Your key is saved on this browser. Refresh when you’re online to confirm setup and save
            your recovery code.
          </p>
        } @else if (needsRestore()) {
          @if (backup() === null) {
            <p>
              On the device where you’re still signed in and can read your chats, open
              <strong>Home → Chat backup.</strong>
              @if (supported) {
                Choose
                <strong>Back up with a passkey</strong>
                and tap
                <strong>Refresh</strong>
                here.
              }
            </p>
          }
          <details [open]="!backup() || !supported">
            <summary>
              {{ backup() && supported ? 'Use recovery code instead' : 'Use your recovery code' }}
            </summary>
            @if (backup() === null) {
              <p>
                Enter a saved code or choose
                <strong>Show recovery code</strong>
                on the other device if available.
              </p>
            }
            <p>Messages without a backup stay on the devices that received them.</p>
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
            <p>Signing in alone can’t restore your chats.</p>
          </details>
        } @else if (!keys.registered && data.channel) {
          <p>Set up a chat key for your account.</p>
          <button mat-flat-button type="button" (click)="prepareKey(false)" [disabled]="busy()">
            Create chat key
          </button>
        } @else if (!keys.registered) {
          <p>Chat setup runs automatically. Stay online and refresh in a moment.</p>
        }

        @if (data.channel && keys.unlocked && (keys.fingerprint || keys.peers.length)) {
          <details [open]="changedKeys()">
            <summary>Verify chat members</summary>
            <p>
              Compare fingerprints outside GangGang to confirm who owns each key. Verification
              covers all chats on this browser.
              @if (!changedKeys()) {
                You can send without verifying unless a key changes.
              }
            </p>
            @if (keys.fingerprint; as fingerprint) {
              <h3>Your fingerprint</h3>
              <code>{{ fingerprint }}</code>
            }
            <ul class="peers">
              @for (peer of members(); track peer.user) {
                <li>
                  <strong>{{ data.nameOf?.(peer.user) }}</strong>
                  @if (peer.needsDevice) {
                    <p class="peer-state">Needs to reopen GangGang · Can’t read new messages</p>
                  }
                  @if (peer.fingerprint; as fingerprint) {
                    <code>{{ fingerprint }}</code>
                    @if (peer.verified && !peer.changed) {
                      <p class="peer-state">Verified</p>
                    } @else {
                      <p class="peer-state">
                        {{ peer.changed ? 'Key changed · Verify before sending' : 'Unverified' }}
                      </p>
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
                  } @else {
                    <p class="peer-state">No key yet · Can’t read new messages</p>
                  }
                </li>
              }
            </ul>
          </details>
        }
      } @else if (busy()) {
        <p role="status">Loading…</p>
      }
      @if (data.channel && !prepared() && (hasLocalKeys() || status()?.unlocked)) {
        <details>
          <summary>Manage chat keys</summary>
          @if (status()?.unlocked) {
            <button
              mat-button
              type="button"
              (click)="prepareKey(true)"
              [disabled]="busy() || !!revealedCode()"
            >
              Replace chat key
            </button>
          }
          @if (hasLocalKeys()) {
            <button
              mat-button
              type="button"
              (click)="forgetKey()"
              [disabled]="busy() || !!revealedCode()"
            >
              Forget keys on this device
            </button>
          }
        </details>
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
      overflow-wrap: anywhere;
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
    details {
      margin-block-start: 12px;
      border-block-start: 1px solid var(--mat-sys-outline-variant);
    }
    summary {
      cursor: pointer;
      padding-block: 12px;
      color: var(--mat-sys-primary);
      font: var(--mat-sys-label-large);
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
  private readonly notify = inject(NotifyService);
  private readonly destroy = inject(DestroyRef);

  protected readonly supported = passkeySupported();
  protected readonly backup = signal<HistoryBackup | null | undefined>(undefined);
  protected readonly progress = computed(() => {
    const progress = this.sealed.progress();
    return progress?.user === this.data.user ? progress.state : null;
  });

  protected sync() {
    if (this.active()) void this.sealed.maintainHistory(this.data.user, true);
  }

  protected readonly validatedCode = signal<(() => string) | null>(null);
  protected async validateCode() {
    const keys = this.status();
    const print = keys?.expected;
    const code = this.recoveryCode.value;
    if (!print || !keys.unlocked || !code.trim() || this.backup() !== null) return;
    await this.perform(async () => {
      const validated = await this.sealed.validateHistoryCode(this.data.user, print, code);
      if (this.active() && this.status() === keys && this.recoveryCode.value === code)
        this.validatedCode.set(validated);
    }, 'Could not verify this recovery code. Check it and your connection, then try again.');
  }

  protected async passkey() {
    const keys = this.status();
    const backup = this.backup();
    if (!keys?.expected || !this.supported || backup === undefined || keys.archiveUnlocked) return;
    const user = this.data.user;
    const print = keys.expected;
    const prompt = () => usePasskey(user, print, backup?.credential);
    const active = () => this.active() && this.status() === keys;
    await this.perform(
      async () => {
        if (backup) {
          await this.sealed.restorePasskey(user, print, backup, prompt, active);
          return this.finishRestore(keys);
        }
        if (keys.unlocked) {
          if (!keys.recoveryPending && !this.validatedCode()) return;
          await this.sealed.enableHistory(
            user,
            print,
            keys.recoveryPending ? null : this.validatedCode(),
            prompt,
            active,
          );
        }
        this.recoveryCode.reset();
        if (this.active()) await this.loadStatus();
      },
      backup
        ? 'Could not restore this backup. Try again or use your saved recovery code.'
        : 'Could not confirm backup. Check your code and connection, then refresh.',
    );
  }

  protected readonly status = signal<KeyStatus | null>(null);
  protected readonly needsRestore = computed(() => {
    const keys = this.status();
    return (
      !!keys?.registered &&
      !keys.setupPending &&
      (!keys.unlocked || (!!this.backup() && !keys.archiveUnlocked))
    );
  });
  protected readonly changedKeys = computed(
    () => !!this.status()?.peers.some((peer) => peer.changed),
  );
  protected readonly unavailable = computed(
    () => this.status()?.peers.filter((peer) => !canReceive(peer)) ?? [],
  );
  protected readonly unavailableNames = computed(() =>
    this.unavailable()
      .map((peer) => this.data.nameOf?.(peer.user))
      .join(', '),
  );
  protected readonly members = computed(() => {
    const peers = this.status()?.peers ?? [];
    if (!this.changedKeys()) return peers;
    return [...peers.filter((peer) => peer.changed), ...peers.filter((peer) => !peer.changed)];
  });
  protected readonly hasLocalKeys = signal(false);
  protected readonly busy = signal(false);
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
    this.recoveryCode.valueChanges
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.validatedCode.set(null));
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
            'Your old key will stop working for future messages. This permanently removes the passkey backup and saved history for the previous key. Only devices with the old keys can read earlier messages. Members will need to verify your new fingerprint.' +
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
    if (
      !code ||
      !status?.registered ||
      (status.unlocked && (!this.backup() || status.archiveUnlocked)) ||
      this.prepared()
    )
      return;
    await this.perform(async () => {
      await this.sealed.restore(this.data.user, code, this.backup(), () => {
        if (!this.active() || this.status() !== status) throw new Error('Chat closed');
      });
      this.finishRestore(status);
    }, 'Could not restore your chat key. Check your recovery code and try again.');
  }

  private finishRestore(status: KeyStatus): void {
    this.recoveryCode.reset();
    if (!this.active() || this.status() !== status) return;
    this.ref.close();
    this.notify.success('Chat access restored');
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
          'This erases your chat keys and earlier unencrypted drafts on this browser. Older keys cannot be recovered. You may lose access to unread messages on this device. You’ll need your linked passkey or saved recovery code to restore your current key. Messages without a backup may be lost.' +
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
    this.validatedCode.set(null);
    this.hideRecovery();
    this.checking.set(null);
    this.status.set(null);
    this.backup.set(undefined);
    const backup = this.sealed.history.status(this.data.user).catch(() => undefined);
    if (!this.data.channel) {
      const status = await this.sealed.inspectRecovery(this.data.user);
      const record = await backup;
      if (!this.active()) return;
      this.backup.set(record);
      this.status.set(status);
      return;
    }
    // Local erasure remains available if the published identity changed or the server is offline.
    const hasLocalKeys = await this.sealed.hasLocalKeys(this.data.user).catch(() => false);
    if (!this.active()) return;
    this.hasLocalKeys.set(hasLocalKeys);
    try {
      const status = await this.sealed.inspect(this.data.user, this.data.channel);
      const record = await backup;
      if (this.active()) {
        this.backup.set(record);
        this.status.set(status);
      }
    } catch {
      if (this.active()) this.error.set('Could not load chat keys. Try refreshing.');
    }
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
    this.busy.set(true);
    this.error.set('');
    this.ref.disableClose = true;
    try {
      await operation();
    } catch (e) {
      if (this.active())
        this.error.set(
          e instanceof UnsupportedPasskey ||
            (e instanceof DOMException && e.name === 'NotSupportedError')
            ? 'This passkey doesn’t support encrypted backups. Try a different provider or use your recovery code.'
            : e instanceof DOMException && e.name === 'NotAllowedError'
              ? 'Passkey request canceled or unavailable. You can try again.'
              : e instanceof RecoveryKeyChanged
                ? 'Your chat key changed. Use the recovery code from the device where you replaced it.'
                : error,
        );
    } finally {
      this.busy.set(false);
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
