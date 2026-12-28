import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogModule,
  MatDialogRef,
  MatDialogState,
} from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { AuthService } from '../../core/auth.service';
import { NotifyService } from '../../core/notify.service';
import {
  addDays,
  clubInstant,
  clubLocalParts,
  formatClubInstant,
  localDate,
} from '../../shared/time/club-time';
import { ChatData } from './chat.data';
import { chatNow } from './chat-clock';
import { containsChatKey } from './encrypted-text';
import {
  EncryptedSchedules,
  type ScheduleData,
  type ScheduleItem,
} from './encrypted-schedules.service';
import { SealedChatService, canReceive } from './sealed-chat.service';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, MatDialogModule, MatButtonModule, MatFormFieldModule, MatInputModule],
  template: `
    <h2 mat-dialog-title>
      {{ editing() ? 'Reschedule message' : data.body ? 'Schedule message' : 'Scheduled messages' }}
    </h2>
    <mat-dialog-content>
      @if (editing() || data.body) {
        @if (editing(); as original) {
          <mat-form-field class="editor" subscriptSizing="dynamic">
            <mat-label>Message</mat-label>
            <textarea
              matInput
              rows="3"
              maxlength="4000"
              autocomplete="off"
              spellcheck="false"
              [disabled]="busy()"
              [ngModel]="text()"
              (ngModelChange)="text.set($event)"
            ></textarea>
          </mat-form-field>
          <p class="muted">
            Rescheduling sends to current members with keys, including anyone who joined since you
            first scheduled this message.
          </p>
          @if (original.mentions.length && original.text !== text()) {
            <p class="muted">Editing the text removes the original mention alerts.</p>
          }
        } @else {
          <p class="quote" translate="no">{{ text() }}</p>
        }
        <div class="quick">
          @for (q of quick; track q.label) {
            <button
              type="button"
              class="chip"
              [disabled]="busy()"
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
              [max]="lastDay"
              [disabled]="busy()"
              [ngModel]="date()"
              (ngModelChange)="date.set($event)"
            />
          </mat-form-field>
          <mat-form-field subscriptSizing="dynamic">
            <mat-label>Time</mat-label>
            <input
              matInput
              type="time"
              [disabled]="busy()"
              [ngModel]="time()"
              (ngModelChange)="time.set($event)"
            />
          </mat-form-field>
        </div>
        @if (sendAt(); as at) {
          <p>Sends {{ label(at) }} in Vilnius time.</p>
        } @else {
          <p>Pick a time between one minute and 30 days from now.</p>
        }
        <p class="muted">
          Encrypted on this device. If members or keys change, the message stays here for review.
        </p>
        @if (needsConfirmation) {
          <label>
            <input
              type="checkbox"
              [disabled]="busy()"
              [ngModel]="confirmed()"
              (ngModelChange)="confirmed.set($event)"
            />
            {{
              onlyMe
                ? 'Only I can read this. Others can see that I posted and may get an alert.'
                : 'I understand that members without a ready device won’t be able to read this message.'
            }}
          </label>
        }
        @if (containsKey()) {
          <p>Keep chat keys out of messages.</p>
        }
      }
      @if (!editing()) {
        @if (list().length) {
          <h3>{{ data.body ? 'Already scheduled' : 'Waiting to send' }}</h3>
          @for (s of list(); track s.id) {
            <section>
              <strong>
                {{ s.status === 'failed' ? 'Not sent' : 'Pending' }} · {{ label(s.send_at) }}
              </strong>
              @if (!s.encrypted) {
                <p>This earlier message is on hold. Reschedule it to send it encrypted.</p>
              }
              @if (s.changed) {
                <p>Members or keys changed. Check who can read new messages before rescheduling.</p>
              }
              <p translate="no">{{ s.text ?? 'Can’t open this message. Check your chat keys.' }}</p>
              @if (canSchedule && s.text) {
                <button mat-button type="button" [disabled]="busy() || loading()" (click)="edit(s)">
                  {{ s.status === 'failed' ? 'Reschedule' : 'Edit' }}
                </button>
              }
              <button mat-button type="button" [disabled]="busy() || loading()" (click)="remove(s)">
                Remove
              </button>
            </section>
          }
        } @else if (!data.body) {
          <p class="muted">{{ loading() ? 'Loading…' : 'Nothing scheduled.' }}</p>
        }
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      @if (editing()) {
        <button mat-button type="button" [disabled]="busy()" (click)="edit(null)">Back</button>
      } @else {
        <button mat-button mat-dialog-close type="button" [disabled]="busy()">
          {{ data.body ? 'Cancel' : 'Close' }}
        </button>
      }
      @if (data.body || editing()) {
        <button mat-flat-button type="button" [disabled]="!ready()" (click)="save()">
          {{ busy() ? 'Saving…' : editing() ? 'Reschedule' : 'Schedule' }}
        </button>
      }
    </mat-dialog-actions>
  `,
  styles: `
    .quote {
      padding: 8px 12px;
      border-radius: 12px;
      background: var(--mat-sys-surface-container);
      max-block-size: 120px;
      overflow-y: auto;
    }
    .quote,
    section p {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      user-select: text;
    }
    .editor {
      width: 100%;
    }
    .quick {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-block: 12px;
    }
    .chip {
      min-block-size: 36px;
      padding: 0 12px;
      border: 1px solid var(--mat-sys-outline-variant);
      border-radius: 18px;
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
    @media (max-width: 425px) {
      .pick {
        grid-template-columns: minmax(0, 1fr);
      }
    }
    section {
      border-top: 1px solid var(--mat-sys-outline-variant);
      padding-block: 12px;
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
  private readonly schedules = inject(EncryptedSchedules);
  private readonly auth = inject(AuthService);
  private readonly secure = inject(SealedChatService);
  private readonly revision = this.secure.revision();
  private readonly destroy = inject(DestroyRef);
  private readonly notify = inject(NotifyService);
  private loadId = 0;
  protected readonly busy = signal(false);
  protected readonly list = signal<ScheduleItem[]>([]);
  protected readonly loading = signal(true);
  protected readonly editing = signal<ScheduleItem | null>(null);
  protected readonly text = signal(this.data.body ?? '');
  protected readonly confirmed = signal(false);
  protected readonly canSchedule =
    !!this.data.status?.unlocked && !this.data.status.peers.some((p) => p.changed);
  protected readonly onlyMe =
    !!this.data.status?.peers.length && !this.data.status.peers.some(canReceive);
  protected readonly needsConfirmation =
    this.onlyMe || this.data.status?.peers.some((p) => p.needsDevice);
  protected readonly today = localDate(new Date(chatNow()));
  protected readonly lastDay = addDays(this.today, 30);
  protected readonly date = signal(this.today);
  protected readonly time = signal('');
  protected readonly quick = this.quickPicks();
  protected readonly containsKey = computed(() => containsChatKey(this.text()));
  protected readonly ready = computed(
    () =>
      this.canSchedule &&
      !this.busy() &&
      !!this.sendAt() &&
      !!this.text().trim() &&
      !this.containsKey() &&
      (!this.needsConfirmation || this.confirmed()),
  );

  private quickPicks() {
    const now = clubLocalParts(new Date(chatNow()).toISOString());
    const inHour = clubLocalParts(new Date(chatNow() + 3_600_000).toISOString());
    const out = [{ label: 'In 1 hour', date: inHour.date, time: inHour.time }];
    if (now.time < '17:30') out.push({ label: 'Today 18:00', date: this.today, time: '18:00' });
    if (now.time < '19:30') out.push({ label: 'Today 20:00', date: this.today, time: '20:00' });
    out.push({ label: 'Tomorrow 9:00', date: addDays(this.today, 1), time: '09:00' });
    return out;
  }

  protected readonly sendAt = computed(() => {
    if (!this.date() || !this.time()) return null;
    const at = clubInstant(this.date(), this.time());
    const delay = Date.parse(at) - chatNow();
    return delay >= 60_000 && delay <= 30 * 86_400_000 ? at : null;
  });

  constructor() {
    effect(() => {
      if (!this.active()) {
        this.list.set([]);
        this.text.set('');
        this.editing.set(null);
        this.pending = undefined;
        this.ref.close();
      }
    });
    void this.load();
  }

  private active = () =>
    !this.destroy.destroyed &&
    this.ref.getState() === MatDialogState.OPEN &&
    this.data.senderId === this.auth.user()?.id &&
    this.revision === this.secure.revision();

  private async load(): Promise<void> {
    const id = ++this.loadId;
    this.loading.set(true);
    try {
      const list = await this.schedules.list(this.data);
      if (this.active() && id === this.loadId) this.list.set(list);
    } catch (e) {
      if (this.active()) this.notify.error(e, 'Could not load scheduled messages.');
    } finally {
      if (id === this.loadId) this.loading.set(false);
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

  protected edit(s: ScheduleItem | null) {
    if (this.busy()) return;
    this.editing.set(s);
    this.text.set(s?.text ?? this.data.body ?? '');
    const at = s && s.status === 'pending' ? clubLocalParts(s.send_at) : null;
    this.date.set(at?.date ?? this.today);
    this.time.set(at?.time ?? '');
    this.confirmed.set(false);
  }

  private setBusy(value: boolean) {
    this.busy.set(value);
    this.ref.disableClose = value;
  }

  private pending?: {
    text: string;
    at: string;
    id?: string;
    request: Awaited<ReturnType<EncryptedSchedules['prepare']>>;
  };

  protected async save(): Promise<void> {
    const at = this.sendAt();
    if (!at || !this.active() || !this.ready()) return;
    const original = this.editing();
    const text = this.text().trim();
    this.setBusy(true);
    try {
      // A retry after a dropped acknowledgement uses the exact same request.
      if (
        !this.pending ||
        this.pending.text !== text ||
        this.pending.at !== at ||
        this.pending.id !== original?.id
      ) {
        const request = await this.schedules.prepare(this.data, text, at, original ?? undefined);
        if (!this.active()) return;
        this.pending = { text, at, id: original?.id, request };
      }
      await this.schedules.save(this.data.senderId, this.pending.request, this.active);
      if (!this.active()) return;
      this.pending = undefined;
      this.notify.success(`Scheduled for ${this.label(at)}`);
      if (!original) this.ref.close(true);
      else {
        this.list.update((list) => list.filter((item) => item.id !== original.id));
        this.setBusy(false);
        this.edit(null);
        void this.load();
      }
    } catch (e) {
      if (this.active()) {
        const code = (e as { code?: string })?.code;
        this.notify.error(
          null,
          code === 'P7502'
            ? 'Members or keys changed. Reopen chat keys before scheduling.'
            : code === '22023' || code === 'P0001'
              ? (e as Error).message
              : 'Could not confirm. Check scheduled messages before trying again.',
        );
        void this.load();
      }
    } finally {
      this.setBusy(false);
    }
  }

  protected async remove(s: ScheduleItem): Promise<void> {
    if (this.busy() || !this.active()) return;
    this.setBusy(true);
    try {
      await this.chat.cancelScheduled(s.id, this.data.senderId);
      this.list.update((l) => l.filter((x) => x.id !== s.id));
      this.pending = undefined;
    } catch (e) {
      if (this.active()) this.notify.error(e, 'Could not remove it.');
      if (this.active()) void this.load();
    } finally {
      this.setBusy(false);
    }
  }
}

export function openSchedule(
  dialog: MatDialog,
  data: ScheduleData,
): MatDialogRef<ScheduleDialog, boolean> {
  return dialog.open(ScheduleDialog, { data, width: '440px', maxWidth: '94vw', autoFocus: false });
}
