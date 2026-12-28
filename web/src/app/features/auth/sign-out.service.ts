import { ChangeDetectionStrategy, Component, Injectable, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule } from '@angular/material/dialog';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../../core/auth.service';
import { NotifyService } from '../../core/notify.service';
import { confirmAction } from '../../shared/ui/confirm-dialog';
import { CallService } from '../calls/call.service';
import { hasLegacyOutbox } from '../chat/chat-storage';
import { ChatKeysDialog, type ChatKeysData } from '../chat/chat-keys.dialog';
import { SealedChatService, type LocalChatKeyState } from '../chat/sealed-chat.service';
import { NotificationService } from '../notifications/notification.service';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule, MatDialogModule],
  template: `
    <h2 mat-dialog-title>Sign out and remove chat keys?</h2>
    <mat-dialog-content>
      @if (data.backedUp) {
        <p>
          Restore backed-up chats with your passkey or saved recovery code. Wait for earlier
          messages to finish backing up before signing out.
        </p>
      } @else if (!data.recoveryPending && !data.setupPending) {
        <p>You’ll need a linked passkey or saved recovery code to reopen chats on this browser.</p>
      }
      @if (data.recoveryPending || data.setupPending) {
        <p>
          Your recovery code is still unsaved here. If no other device has your chat key, signing
          out without saving could permanently lock you out of your encrypted chats.
        </p>
      }
      <p>Messages without a backup may become unreadable.</p>
      @if (data.earlierKeys) {
        <p>Restoring your current key cannot restore earlier keys or the messages they protect.</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button [mat-dialog-close]="false" cdkFocusInitial>Cancel</button>
      @if (data.recoveryPending || data.setupPending) {
        <button mat-button [mat-dialog-close]="true">Sign out without saving</button>
        <button mat-flat-button [mat-dialog-close]="'save-code'">Back up chats</button>
      } @else {
        <button mat-flat-button [mat-dialog-close]="true">Sign out</button>
      }
    </mat-dialog-actions>
  `,
})
export class SignOutDialog {
  protected readonly data = inject<LocalChatKeyState>(MAT_DIALOG_DATA);
}

@Injectable({ providedIn: 'root' })
export class SignOutService {
  private readonly auth = inject(AuthService);
  private readonly calls = inject(CallService);
  private readonly dialog = inject(MatDialog);
  private readonly sealed = inject(SealedChatService);
  private readonly notifications = inject(NotificationService);
  private readonly notify = inject(NotifyService);
  private readonly signingOut = signal(false);
  readonly busy = this.signingOut.asReadonly();

  async signOut(): Promise<boolean> {
    if (this.busy()) return false;
    this.signingOut.set(true);
    try {
      await this.auth.ready;
      const user = this.auth.user()?.id;
      if (!user) return true;
      const generation = this.auth.generation();
      const active = () => this.auth.generation() === generation;

      if (hasLegacyOutbox(user)) {
        const proceed = await confirmAction(this.dialog, {
          title: 'Unsent messages will stay on this browser',
          message:
            'Older versions saved some messages unencrypted. Cancel to review or discard them in their chats before signing out.',
          confirmLabel: 'Continue signing out',
        });
        if (!proceed || !active()) return false;
      }
      while (active()) {
        const state = await this.sealed.localKeyState(user).catch(() => null);
        if (!active()) return false;
        if (state?.hasKeys) {
          const confirm = this.dialog.open<SignOutDialog, LocalChatKeyState, boolean | 'save-code'>(
            SignOutDialog,
            { data: state, width: '420px' },
          );
          const decision = await firstValueFrom(confirm.afterClosed());
          if (!active() || !decision) return false;
          if (decision === 'save-code') {
            if (state.setupPending) {
              await this.sealed.ensureChatKey(user);
              if (!active()) return false;
            }
            const recovery = this.dialog.open<ChatKeysDialog, ChatKeysData>(ChatKeysDialog, {
              data: { user, channel: null, active },
              width: '420px',
            });
            await firstValueFrom(recovery.afterClosed());
            continue;
          }
        }

        // Stop capture before any asynchronous key or subscription cleanup.
        if (state) this.calls.stopForSignOut();
        const cleared = await (state
          ? this.sealed.forget(user, state).catch(() => null)
          : Promise.resolve(null));
        if (!active()) return false;
        // A setup or key change in another tab needs a new warning before removal.
        if (cleared === false) continue;
        if (cleared === null) {
          const proceed = await confirmAction(this.dialog, {
            title: 'This browser could not clear all chat data',
            message:
              'Chat keys or earlier unencrypted drafts may stay on this browser after signing out. You can cancel and try again, or sign out now and clear the site’s data in your browser settings.',
            confirmLabel: 'Sign out anyway',
            destructive: true,
          });
          if (!proceed || !active()) return false;
          if (!state) this.calls.stopForSignOut();
        }
        const pushCleared = await this.notifications.forgetDevice();
        if (pushCleared === false)
          this.notify.error(
            null,
            'Notifications may still arrive. Turn them off for this site in your browser settings.',
          );
        if (!active()) return false;
        try {
          await this.auth.signOut(navigator.onLine ? 'global' : 'local');
        } catch {
          if (!active()) return !this.auth.user();
          // A stopped network connection must still allow removal of this browser session.
          await this.auth.signOut('local');
        }
        return !this.auth.user();
      }
      return false;
    } catch (error) {
      this.notify.error(error, 'Could not sign out. Please try again.');
      return false;
    } finally {
      this.signingOut.set(false);
    }
  }
}
