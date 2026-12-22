import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogModule,
  MatDialogRef,
} from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { NotifyService } from '../../core/notify.service';
import {
  addDays,
  clubInstant,
  clubLocalParts,
  formatClubInstant,
  localDate,
} from '../../shared/time/club-time';
import { ChatData, type ScheduledMessage } from './chat.data';

interface ScheduleData {
  senderId: string;
  channelId: string;
  /** The text in the message box (empty: only the list of scheduled messages). */
  body: string;
  mentions: string[];
}

/** Result: true when a message was scheduled (the message box can be cleared). */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, MatDialogModule, MatButtonModule, MatFormFieldModule, MatInputModule],
  template: `
    <h2 mat-dialog-title>{{ data.body ? 'Schedule message' : 'Scheduled messages' }}</h2>
    <mat-dialog-content>
      @if (data.body) {
        <p>Scheduled messages are stored and sent without end-to-end encryption.</p>
        <p class="quote">{{ data.body }}</p>
        <div class="quick">
          @for (q of quick(); track q.label) {
            <button
              type="button"
              class="chip"
              [class.on]="date() === q.date && time() === q.time"
              (click)="date.set(q.date); time.set(q.time)"
            >
              {{ q.label }}
            </button>
          }
        </div>
        <div class="pick">
          <mat-form-field subscriptSizing="dynamic">
            <mat-label>Day</mat-label>
            <input
              matInput
              type="date"
              [min]="today"
              [ngModel]="date()"
              (ngModelChange)="date.set($event)"
            />
          </mat-form-field>
          <mat-form-field subscriptSizing="dynamic">
            <mat-label>Time</mat-label>
            <input matInput type="time" [ngModel]="time()" (ngModelChange)="time.set($event)" />
          </mat-form-field>
        </div>
        @if (sendAt(); as at) {
          <p class="muted">Sends {{ label(at) }}</p>
        }
      }
      @if (list().length) {
        <h3>{{ data.body ? 'Already scheduled' : 'Waiting to send' }}</h3>
        <ul role="list">
          @for (s of list(); track s.id) {
            <li>
              <span class="text">
                <strong>{{ label(s.send_at) }}</strong>
                <span>{{ s.body }}</span>
              </span>
              <button mat-button type="button" (click)="cancel(s)">Cancel</button>
            </li>
          }
        </ul>
      } @else if (!data.body) {
        <p class="muted">Nothing scheduled.</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button mat-dialog-close type="button">
        {{ data.body ? 'Cancel' : 'Close' }}
      </button>
      @if (data.body) {
        <button mat-flat-button type="button" [disabled]="!sendAt() || busy()" (click)="save()">
          Schedule
        </button>
      }
    </mat-dialog-actions>
  `,
  styles: `
    .quote {
      margin: 0 0 12px;
      padding: 8px 12px;
      border-radius: 12px;
      background: var(--mat-sys-surface-container);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      max-block-size: 120px;
      overflow-y: auto;
    }
    .quick {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-block-end: 12px;
    }
    .chip {
      min-block-size: 32px;
      padding: 0 12px;
      border: 1px solid var(--mat-sys-outline-variant);
      border-radius: 16px;
      background: none;
      color: var(--mat-sys-on-surface);
      font: var(--mat-sys-label-large);
      cursor: pointer;
    }
    .chip.on {
      border-color: transparent;
      background: var(--mat-sys-secondary-container);
      color: var(--mat-sys-on-secondary-container);
    }
    .pick {
      display: grid;
      grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr);
      gap: 8px;
    }
    h3 {
      margin: 16px 0 4px;
      font: var(--mat-sys-title-small);
    }
    ul {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    li {
      display: flex;
      align-items: center;
      gap: 8px;
      padding-block: 6px;
    }
    li + li {
      border-block-start: 1px solid var(--mat-sys-outline-variant);
    }
    .text {
      flex: 1;
      min-inline-size: 0;
      display: grid;
      span {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: var(--mat-sys-on-surface-variant);
      }
    }
    .muted {
      color: var(--mat-sys-on-surface-variant);
    }
  `,
})
export class ScheduleDialog {
  protected readonly data = inject<ScheduleData>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<ScheduleDialog, boolean>);
  private readonly chat = inject(ChatData);
  private readonly notify = inject(NotifyService);

  protected readonly today = localDate();
  protected readonly date = signal(this.today);
  protected readonly time = signal('');
  protected readonly busy = signal(false);
  protected readonly list = signal<ScheduledMessage[]>([]);

  /** Quick picks: in an hour, this evening, tomorrow morning. */
  protected readonly quick = computed(() => {
    const now = clubLocalParts(new Date().toISOString());
    const inHour = clubLocalParts(new Date(Date.now() + 3_600_000).toISOString());
    const out = [{ label: 'In 1 hour', date: inHour.date, time: inHour.time }];
    if (now.time < '17:30') out.push({ label: 'Today 18:00', date: this.today, time: '18:00' });
    if (now.time < '19:30') out.push({ label: 'Today 20:00', date: this.today, time: '20:00' });
    out.push({ label: 'Tomorrow 9:00', date: addDays(this.today, 1), time: '09:00' });
    return out;
  });

  protected readonly sendAt = computed(() => {
    if (!this.date() || !this.time()) return null;
    const at = clubInstant(this.date(), this.time());
    return Date.parse(at) > Date.now() + 60_000 ? at : null;
  });

  constructor() {
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      this.list.set(await this.chat.scheduled(this.data.channelId, this.data.senderId));
    } catch (e) {
      console.warn(e);
    }
  }

  protected label(iso: string): string {
    const day = localDate(new Date(iso));
    const time = formatClubInstant(iso, { hour: '2-digit', minute: '2-digit' });
    if (day === this.today) return `today at ${time}`;
    if (day === addDays(this.today, 1)) return `tomorrow at ${time}`;
    return formatClubInstant(iso, {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  protected async save(): Promise<void> {
    const at = this.sendAt();
    if (!at) return;
    this.busy.set(true);
    try {
      await this.chat.schedule(
        this.data.senderId,
        this.data.channelId,
        this.data.body,
        new Date(at),
        this.data.mentions,
      );
      this.notify.success(`Scheduled: sends ${this.label(at)}`);
      this.ref.close(true);
    } catch (e) {
      this.notify.error(e, 'Could not schedule the message.');
    } finally {
      this.busy.set(false);
    }
  }

  protected async cancel(s: ScheduledMessage): Promise<void> {
    try {
      await this.chat.cancelScheduled(s.id, this.data.senderId);
      this.list.update((l) => l.filter((x) => x.id !== s.id));
    } catch (e) {
      this.notify.error(e, 'Could not cancel it.');
    }
  }
}

export function openSchedule(
  dialog: MatDialog,
  data: ScheduleData,
): MatDialogRef<ScheduleDialog, boolean> {
  return dialog.open(ScheduleDialog, { data, width: '440px', maxWidth: '94vw', autoFocus: false });
}
