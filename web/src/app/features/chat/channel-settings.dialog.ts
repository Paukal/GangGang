import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatRadioModule } from '@angular/material/radio';
import { ClubService, displayName } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { MembersData, type MemberRow } from '../members/members.data';
import { Avatar } from '../../shared/ui/avatar';
import { formatClubInstant } from '../../shared/time/club-time';
import { ChatData, daysLeft, type Channel } from './chat.data';

export interface ChannelSettingsData {
  clubId: string;
  /** Edit this channel; omitted = create a new one. */
  channel?: Channel;
  /** Only show who's in it (people who can't change the channel). */
  readOnly?: boolean;
}

/**
 * Create a channel, or change one: name, who sees it (everyone or picked members;
 * admins always see every channel) and whether it's deleted after a number of days.
 * Resolves with the saved channel.
 */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatCheckboxModule,
    MatDialogModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatRadioModule,
    Avatar,
  ],
  template: `
    <h2 mat-dialog-title>{{ title }}</h2>
    <form [formGroup]="form" (ngSubmit)="save()">
      <mat-dialog-content class="content">
        @if (!data.readOnly) {
          <mat-form-field>
            <mat-label>Channel name</mat-label>
            <input matInput formControlName="name" maxlength="60" required cdkFocusInitial />
          </mat-form-field>
          <mat-form-field>
            <mat-label>What it's for (optional)</mat-label>
            <input matInput formControlName="description" maxlength="200" />
          </mat-form-field>

          <h3>Who sees this channel</h3>
          <mat-radio-group formControlName="visibility" class="radios">
            <mat-radio-button value="everyone">Everyone in the club</mat-radio-button>
            <mat-radio-button value="members">Selected members</mat-radio-button>
          </mat-radio-group>
        }

        @if (visibility() === 'members') {
          <p class="muted hint">Admins can always open every channel.</p>
          @if (members(); as list) {
            <ul class="people" role="list">
              @for (m of list; track m.user_id) {
                <li>
                  <mat-checkbox
                    [checked]="picked().has(m.user_id)"
                    [disabled]="data.readOnly || isLocked(m.user_id)"
                    (change)="toggle(m.user_id, $event.checked)"
                  >
                    <span class="person">
                      <app-avatar
                        [path]="m.profile.avatar_path"
                        [url]="m.profile.avatar_url"
                        [name]="name(m)"
                        [size]="28"
                      />
                      {{ name(m) }}
                      @if (isLocked(m.user_id)) {
                        <span class="muted">(you)</span>
                      } @else if (m.role === 'admin') {
                        <span class="muted">(admin)</span>
                      }
                    </span>
                  </mat-checkbox>
                </li>
              }
            </ul>
          } @else {
            <p class="muted">Loading members…</p>
          }
        }

        @if (!data.readOnly) {
          <h3>Temporary</h3>
          <mat-checkbox formControlName="temporary">Temporary channel</mat-checkbox>
          @if (temporary()) {
            <div class="days">
              <span>Channel will be deleted after</span>
              <mat-form-field subscriptSizing="dynamic" class="days-field">
                <mat-label>Days</mat-label>
                <input matInput type="number" formControlName="days" min="1" max="365" required />
              </mat-form-field>
              <span>days</span>
            </div>
            <p class="muted hint">
              Everything in it (messages, photos, polls) is deleted for good. Members get a notice a
              day before.
              @if (currentExpiry) {
                Now set to delete on {{ currentExpiry }}.
              }
            </p>
          }
        }
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        @if (data.readOnly) {
          <button mat-flat-button type="button" mat-dialog-close>Close</button>
        } @else {
          <button mat-button type="button" mat-dialog-close>Cancel</button>
          <button mat-flat-button type="submit" [disabled]="!canSave() || busy()">
            {{ data.channel ? 'Save' : 'Create' }}
          </button>
        }
      </mat-dialog-actions>
    </form>
  `,
  styles: `
    .content {
      display: grid;
      gap: 4px;
      min-inline-size: min(420px, 80vw);
    }
    h3 {
      margin: 12px 0 4px;
      font: var(--mat-sys-title-small);
    }
    .radios {
      display: grid;
    }
    .hint {
      margin: 4px 0;
      font: var(--mat-sys-body-small);
    }
    .people {
      list-style: none;
      margin: 0;
      padding: 0;
      max-block-size: 260px;
      overflow-y: auto;
      border: 1px solid var(--mat-sys-outline-variant);
      border-radius: 12px;
    }
    .people li + li {
      border-block-start: 1px solid var(--mat-sys-outline-variant);
    }
    .person {
      display: inline-flex;
      align-items: center;
      gap: 8px;
    }
    .days {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      margin-block-start: 8px;
    }
    .days-field {
      inline-size: 96px;
    }
  `,
})
export class ChannelSettingsDialog {
  protected readonly data = inject<ChannelSettingsData>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<ChannelSettingsDialog, Channel>);
  private readonly chat = inject(ChatData);
  private readonly membersData = inject(MembersData);
  private readonly club = inject(ClubService);
  private readonly notify = inject(NotifyService);

  private readonly myId = this.club.profile()?.id ?? null;
  private readonly initialDays = this.data.channel?.expires_at
    ? daysLeft(this.data.channel.expires_at)
    : 7;
  private initialPicked = new Set<string>();

  protected readonly title = this.data.readOnly
    ? 'Channel members'
    : this.data.channel
      ? 'Channel settings'
      : 'New channel';
  protected readonly currentExpiry = this.data.channel?.expires_at
    ? formatClubInstant(this.data.channel.expires_at, {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      })
    : null;

  protected readonly form = inject(NonNullableFormBuilder).group({
    name: [this.data.channel?.name ?? '', [Validators.required, Validators.maxLength(60)]],
    description: [this.data.channel?.description ?? '', Validators.maxLength(200)],
    visibility: [
      (this.data.channel?.visibility ?? 'everyone') as 'everyone' | 'members',
      Validators.required,
    ],
    temporary: [!!this.data.channel?.expires_at],
    days: [this.initialDays, [Validators.required, Validators.min(1), Validators.max(365)]],
  });

  private readonly value = toSignal(this.form.valueChanges, { initialValue: this.form.value });
  protected readonly visibility = computed(() => this.value().visibility);
  protected readonly temporary = computed(() => !!this.value().temporary);

  protected readonly members = signal<MemberRow[] | null>(null);
  protected readonly picked = signal(new Set<string>());
  protected readonly busy = signal(false);

  protected readonly canSave = computed(() => {
    const v = this.value();
    if (!v.name?.trim()) return false;
    if (v.temporary && !(Number(v.days) >= 1 && Number(v.days) <= 365)) return false;
    // A private channel needs someone in it besides an admin creating it for others.
    if (v.visibility === 'members' && !this.picked().size && !this.isCreatorAlwaysIn())
      return false;
    return true;
  });

  constructor() {
    if (this.data.readOnly) this.form.disable();
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const [list, ids] = await Promise.all([
        this.membersData.list(this.data.clubId, ['active', 'paused']),
        this.data.channel && this.data.channel.visibility === 'members'
          ? this.chat.channelMemberIds(this.data.channel.id)
          : Promise.resolve([] as string[]),
      ]);
      this.initialPicked = new Set(ids);
      this.picked.set(new Set(ids));
      // In read-only mode show only who's in it.
      this.members.set(this.data.readOnly ? list.filter((m) => ids.includes(m.user_id)) : list);
    } catch (e) {
      this.notify.error(e, 'Could not load members.');
      this.members.set([]);
    }
  }

  /** You can't remove yourself when you create a channel, or edit one as a non-admin. */
  protected isLocked(userId: string): boolean {
    return userId === this.myId && this.isCreatorAlwaysIn();
  }

  private isCreatorAlwaysIn(): boolean {
    return !this.data.channel || !this.club.isAdmin();
  }

  protected name(m: MemberRow): string {
    return displayName(m.profile);
  }

  protected toggle(userId: string, on: boolean): void {
    const next = new Set(this.picked());
    if (on) next.add(userId);
    else next.delete(userId);
    this.picked.set(next);
  }

  async save(): Promise<void> {
    if (!this.canSave() || this.busy()) return;
    const v = this.form.getRawValue();
    const memberIds = v.visibility === 'members' ? [...this.picked()] : null;
    const days = v.temporary ? Math.round(Number(v.days)) : null;
    this.busy.set(true);
    try {
      const c = this.data.channel;
      if (!c) {
        this.ref.close(
          await this.chat.createChannel(
            this.data.clubId,
            v.name.trim(),
            v.description.trim(),
            memberIds,
            days,
          ),
        );
        return;
      }
      let saved = c;
      if (v.name.trim() !== c.name || v.description.trim() !== c.description) {
        saved = await this.chat.updateChannel(
          c.id,
          v.name.trim(),
          v.description.trim(),
          c.is_archived,
        );
      }
      if (v.visibility !== c.visibility || (memberIds && !this.samePicked())) {
        saved = await this.chat.setChannelAccess(c.id, memberIds);
      }
      if (!!v.temporary !== !!c.expires_at || (days !== null && days !== this.initialDays)) {
        saved = await this.chat.setChannelExpiry(c.id, days);
      }
      this.ref.close(saved);
    } catch (e) {
      this.notify.error(e, 'Could not save the channel.');
    } finally {
      this.busy.set(false);
    }
  }

  private samePicked(): boolean {
    const now = this.picked();
    return (
      now.size === this.initialPicked.size && [...now].every((id) => this.initialPicked.has(id))
    );
  }
}
