import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { NotifyService } from '../../core/notify.service';
import { formatClubInstant } from '../../shared/time/club-time';
import { ChatData, type ScheduledMessage } from './chat.data';

interface ScheduleData {
  senderId: string;
  channelId: string;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatDialogModule, MatButtonModule],
  template: `
    <h2 mat-dialog-title>Earlier scheduled messages</h2>
    <mat-dialog-content>
      <p>
        These messages are unencrypted. Pending messages can still send until this chat requires
        encryption. Remove any you don’t want sent.
      </p>
      @for (s of list(); track s.id) {
        <section>
          <strong>
            {{ s.status === 'failed' ? 'Not sent' : 'Pending' }} · {{ label(s.send_at) }}
          </strong>
          <p translate="no">{{ s.body }}</p>
          <button mat-button type="button" (click)="remove(s)">Remove</button>
        </section>
      } @empty {
        <p>{{ loading() ? 'Loading…' : 'No messages to review.' }}</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button mat-dialog-close>Close</button>
    </mat-dialog-actions>
  `,
  styles: `
    section {
      border-top: 1px solid var(--mat-sys-outline-variant);
      padding-block: 12px;
    }
    section p {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      user-select: text;
    }
  `,
})
class ScheduleDialog {
  private readonly data = inject<ScheduleData>(MAT_DIALOG_DATA);
  private readonly chat = inject(ChatData);
  private readonly notify = inject(NotifyService);
  protected readonly list = signal<ScheduledMessage[]>([]);
  protected readonly loading = signal(true);

  constructor() {
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      this.list.set(await this.chat.scheduled(this.data.channelId, this.data.senderId));
    } catch (e) {
      this.notify.error(e, 'Could not load scheduled messages.');
    } finally {
      this.loading.set(false);
    }
  }

  protected label(iso: string): string {
    return formatClubInstant(iso, {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  protected async remove(s: ScheduledMessage): Promise<void> {
    try {
      await this.chat.cancelScheduled(s.id, this.data.senderId);
      this.list.update((l) => l.filter((x) => x.id !== s.id));
    } catch (e) {
      this.notify.error(e, 'Could not remove it.');
      await this.load();
    }
  }
}

export function openSchedule(dialog: MatDialog, data: ScheduleData) {
  return dialog.open(ScheduleDialog, { data, width: '440px', maxWidth: '94vw', autoFocus: false });
}
