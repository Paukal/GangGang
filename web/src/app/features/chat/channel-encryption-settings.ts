import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  input,
  linkedSignal,
  output,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { AuthService } from '../../core/auth.service';
import { ClubService } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { confirmAction } from '../../shared/ui/confirm-dialog';
import { ChatData, type Channel } from './chat.data';

@Component({
  selector: 'app-channel-encryption-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule],
  template: `
    @if (admin()) {
      <section>
        <h3>Channel encryption requirement</h3>
        @if (required()) {
          <p>
            New messages must be encrypted. Older app versions and plaintext schedules cannot send
            here.
          </p>
        } @else {
          <p>
            Older app versions and plaintext schedules can still send unencrypted messages here.
          </p>
        }
        <button
          mat-stroked-button
          type="button"
          [disabled]="busy() || disabled()"
          (click)="changeMode()"
        >
          {{ required() ? 'Allow unencrypted messages' : 'Require encrypted messages' }}
        </button>
      </section>
    }
  `,
})
export class ChannelEncryptionSettings {
  readonly channel = input.required<Channel>();
  readonly disabled = input(false);
  readonly modeChanged = output<boolean>();
  readonly busyChanged = output<boolean>();

  private readonly auth = inject(AuthService);
  private readonly club = inject(ClubService);
  private readonly data = inject(ChatData);
  private readonly dialog = inject(MatDialog);
  private readonly notify = inject(NotifyService);
  private readonly destroy = inject(DestroyRef);

  protected readonly admin = computed(() => {
    const channel = this.channel();
    const user = this.auth.user()?.id;
    const membership = this.club.membership();
    return user &&
      membership?.user_id === user &&
      membership.club_id === channel.club_id &&
      this.club.isAdmin() &&
      channel.kind !== 'direct' &&
      !channel.is_archived
      ? user
      : null;
  });
  protected readonly required = linkedSignal(() => this.channel().sealed_only);
  protected readonly busy = signal(false);

  protected async changeMode(): Promise<void> {
    const user = this.admin();
    if (!user || this.busy() || this.disabled()) return;
    const channel = this.channel();
    const wasRequired = this.required();
    const required = !wasRequired;
    const current = () =>
      !this.destroy.destroyed &&
      this.admin() === user &&
      this.channel() === channel &&
      this.required() === wasRequired;
    this.busy.set(true);
    this.busyChanged.emit(true);
    try {
      const confirmed = await confirmAction(this.dialog, {
        title: required ? 'Require encrypted messages?' : 'Allow unencrypted messages?',
        message: required
          ? 'Older apps can’t send unencrypted messages here. Unencrypted schedules due while this is on will fail and won’t retry if you turn it off. Earlier messages keep their current protection.'
          : 'Older apps and pending schedules can send here again. Failed schedules won’t retry. Earlier encrypted messages stay encrypted.',
        confirmLabel: required ? 'Require encryption' : 'Allow unencrypted',
        destructive: !required,
      });
      if (!confirmed || !current()) return;
      const saved = await this.data.setChannelSealedOnly(user, channel.id, required);
      if (!current()) return;
      this.required.set(saved);
      this.modeChanged.emit(saved);
      this.notify.success(
        saved
          ? 'Encryption is required in this channel.'
          : 'Unencrypted messages are allowed in this channel.',
      );
    } catch (error) {
      if (current()) this.notify.error(error, 'Could not change the encryption requirement.');
    } finally {
      if (!this.destroy.destroyed) {
        this.busy.set(false);
        this.busyChanged.emit(false);
      }
    }
  }
}
