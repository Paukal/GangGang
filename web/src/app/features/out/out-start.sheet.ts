import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatBottomSheetRef } from '@angular/material/bottom-sheet';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { AuthService } from '../../core/auth.service';
import { ClubService } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { shrinkPhoto, type ShrunkPhoto } from '../chat/shrink-image';
import { ChatData, type Channel } from '../chat/chat.data';
import { SealedChatService, canReceive } from '../chat/sealed-chat.service';
import { DrunkMeter } from './drunk-meter';
import {
  OUT_DURATIONS,
  outUntilLabel,
  OutService,
  type OutMode,
  type OutStatus,
} from './out.service';

/** Post "I'm out" / "I'm free": where or what, how long, and an optional photo. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, MatButtonModule, MatIconModule, MatProgressSpinnerModule, DrunkMeter],
  template: `
    <h2>Spontaneous plans</h2>
    <div class="modes" role="radiogroup" aria-label="What's up">
      <button
        type="button"
        role="radio"
        class="mode"
        [class.on]="mode() === 'out'"
        [attr.aria-checked]="mode() === 'out'"
        (click)="mode.set('out')"
      >
        <span class="big" aria-hidden="true">🍻</span>
        <strong>I'm out</strong>
        <span class="hint">Already somewhere</span>
      </button>
      <button
        type="button"
        role="radio"
        class="mode"
        [class.on]="mode() === 'free'"
        [attr.aria-checked]="mode() === 'free'"
        (click)="mode.set('free')"
      >
        <span class="big" aria-hidden="true">🙋</span>
        <strong>I'm free</strong>
        <span class="hint">Up for something</span>
      </button>
    </div>

    <input
      class="note"
      name="note"
      [(ngModel)]="note"
      maxlength="140"
      autocomplete="off"
      [placeholder]="
        mode() === 'out'
          ? 'Where are you? e.g. Bar X, Old Town'
          : 'What do you feel like? e.g. pizza'
      "
      [attr.aria-label]="mode() === 'out' ? 'Where are you?' : 'What do you feel like?'"
    />

    <div class="durations" role="radiogroup" aria-label="For how long">
      @for (d of durations; track d.minutes) {
        <button
          type="button"
          role="radio"
          class="chip"
          [class.on]="minutes() === d.minutes"
          [attr.aria-checked]="minutes() === d.minutes"
          (click)="minutes.set(d.minutes)"
        >
          {{ d.label }}
        </button>
      }
    </div>

    <div class="tipsy">
      @if (tipsy() === null) {
        <button type="button" class="chip" (click)="tipsy.set(30)">🍺 Add a drunk-o-meter</button>
      } @else {
        <app-drunk-meter [value]="tipsy()!" [surprise]="true" />
        <span class="hint">🎁 A random club emoji shows up when you post. Surprise!</span>
        <div class="tipsy-row">
          <input
            type="range"
            min="0"
            max="100"
            step="5"
            aria-label="How drunk are you, in percent"
            [value]="tipsy()"
            (input)="tipsy.set(+$any($event.target).value)"
          />
          <button
            type="button"
            class="chip"
            aria-label="Remove the drunk-o-meter"
            (click)="tipsy.set(null)"
          >
            ✕
          </button>
        </div>
      }
    </div>

    <div class="tipsy">
      @if (hype() === null) {
        <button type="button" class="chip" (click)="hype.set(50)">🔥 Add a hype meter</button>
      } @else {
        <app-drunk-meter kind="hype" [value]="hype()!" [surprise]="true" />
        <div class="tipsy-row">
          <input
            type="range"
            min="0"
            max="100"
            step="5"
            aria-label="How hyped are you, in percent"
            [value]="hype()"
            (input)="hype.set(+$any($event.target).value)"
          />
          <button
            type="button"
            class="chip"
            aria-label="Remove the hype meter"
            (click)="hype.set(null)"
          >
            ✕
          </button>
        </div>
      }
    </div>

    <div class="photo-row">
      @if (preview(); as url) {
        <span class="thumb">
          <img [src]="url" alt="Your photo" />
          <button type="button" class="remove" aria-label="Remove photo" (click)="clearPhoto()">
            <mat-icon>close</mat-icon>
          </button>
        </span>
      } @else {
        <label class="pick">
          <mat-icon aria-hidden="true">photo_camera</mat-icon>
          Camera
          <input type="file" accept="image/*" capture="environment" (change)="picked($event)" />
        </label>
        <label class="pick">
          <mat-icon aria-hidden="true">image</mat-icon>
          Gallery
          <input type="file" accept="image/*" (change)="picked($event)" />
        </label>
        <span class="hint">Photo is optional</span>
      }
    </div>

    <p class="hint">
      The whole club can see your note and photo. Statuses aren't end-to-end encrypted. Your note
      may appear in notifications.
    </p>
    @if (destination(); as target) {
      <label>
        <input type="checkbox" [(ngModel)]="alsoSend" [disabled]="posting()" />
        Also send an encrypted copy to {{ target.name }}
      </label>
      @if (alsoSend) {
        <p class="hint">
          Only members with chat keys can read the copy. It stays in chat after your status ends.
        </p>
      }
    }
    <div class="actions">
      <button mat-button type="button" (click)="ref.dismiss()">Cancel</button>
      <button mat-flat-button type="button" [disabled]="posting()" (click)="post()">
        @if (posting()) {
          <mat-progress-spinner diameter="18" mode="indeterminate" />
        } @else {
          Post
        }
      </button>
    </div>
  `,
  styles: `
    :host {
      display: grid;
      gap: 14px;
      padding: 4px 4px 12px;
    }
    h2 {
      margin: 0;
      font: var(--mat-sys-title-large);
    }
    .modes {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }
    .mode {
      display: grid;
      justify-items: center;
      gap: 2px;
      padding: 12px 8px;
      border: 1.5px solid var(--mat-sys-outline-variant);
      border-radius: 16px;
      background: none;
      color: inherit;
      font: var(--mat-sys-body-medium);
      cursor: pointer;
      &.on {
        border-color: var(--mat-sys-primary);
        background: var(--mat-sys-primary-container);
        color: var(--mat-sys-on-primary-container);
      }
    }
    .big {
      font-size: 32px;
      line-height: 1.1;
    }
    .hint {
      margin: 0;
      font: var(--mat-sys-body-small);
      color: var(--mat-sys-on-surface-variant);
    }
    .mode.on .hint {
      color: inherit;
    }
    .note {
      box-sizing: border-box;
      inline-size: 100%;
      padding: 12px 14px;
      border: 1px solid var(--mat-sys-outline);
      border-radius: 12px;
      background: transparent;
      color: inherit;
      font: var(--mat-sys-body-large);
      &:focus {
        outline: 2px solid var(--mat-sys-primary);
        outline-offset: -1px;
      }
    }
    .durations {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .chip {
      padding: 6px 14px;
      border: 1px solid var(--mat-sys-outline);
      border-radius: 8px;
      background: none;
      color: inherit;
      font: var(--mat-sys-label-large);
      cursor: pointer;
      &.on {
        border-color: transparent;
        background: var(--mat-sys-secondary-container);
        color: var(--mat-sys-on-secondary-container);
      }
    }
    .tipsy {
      margin-block-end: 12px;
      app-drunk-meter {
        margin-block-end: 4px;
      }
    }
    .tipsy-row {
      display: flex;
      align-items: center;
      gap: 8px;
      input {
        flex: 1;
        min-inline-size: 0;
        accent-color: var(--mat-sys-primary);
      }
    }
    .photo-row {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
    }
    .pick {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 12px;
      border-radius: 20px;
      background: var(--mat-sys-surface-container-high);
      font: var(--mat-sys-label-large);
      cursor: pointer;
      input {
        display: none;
      }
    }
    .thumb {
      position: relative;
      img {
        display: block;
        inline-size: 72px;
        block-size: 72px;
        object-fit: cover;
        border-radius: 12px;
      }
    }
    .remove {
      position: absolute;
      inset-block-start: -8px;
      inset-inline-end: -8px;
      display: grid;
      place-items: center;
      inline-size: 26px;
      block-size: 26px;
      padding: 0;
      border: 0;
      border-radius: 50%;
      background: var(--mat-sys-inverse-surface);
      color: var(--mat-sys-inverse-on-surface);
      cursor: pointer;
      mat-icon {
        font-size: 18px;
        inline-size: 18px;
        block-size: 18px;
      }
    }
    .actions {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
    }
  `,
})
export class OutStartSheet {
  protected readonly ref = inject<MatBottomSheetRef<OutStartSheet, OutStatus>>(MatBottomSheetRef);
  private readonly outs = inject(OutService);
  private readonly club = inject(ClubService);
  private readonly auth = inject(AuthService);
  private readonly poster = this.auth.user()?.id;
  private readonly chat = inject(ChatData);
  private readonly secure = inject(SealedChatService);
  protected readonly destination = signal<Channel | null>(null);
  protected alsoSend = false;

  constructor() {
    const club = this.club.clubId();
    if (club)
      void this.findChat(club).catch(() => {
        /* Status posting works without chat. */
      });
  }

  private async findChat(club: string) {
    for (const slug of ['weekly', 'general']) {
      const target = await this.chat.channelBySlug(club, slug);
      if (target && !target.is_archived && target.club_id === club) {
        this.destination.set(target);
        return;
      }
    }
  }

  private async sendCopy(
    me: string,
    target: Channel,
    status: OutStatus,
    photo: ShrunkPhoto | null,
    revision: number,
  ) {
    const current = () =>
      this.auth.user()?.id === me &&
      this.club.clubId() === target.club_id &&
      this.secure.revision() === revision;
    if (!current() || target.club_id !== status.club_id || status.user_id !== me) return false;
    const keys = await this.secure.inspect(me, target.id);
    if (
      !current() ||
      !keys.unlocked ||
      !keys.peers.some(canReceive) ||
      keys.peers.some((p) => p.changed)
    )
      return false;
    const out = status.mode === 'out';
    const body =
      (out ? "🍻 I'm out" : "🙋 I'm free") +
      (status.note ? ' · ' + status.note : '') +
      ' · ' +
      outUntilLabel(status) +
      (out ? '. Join me!' : ". Who's in?") +
      (status.tipsy != null ? ' (Drunk-o-meter ' + status.tipsy + '%)' : '') +
      (status.hype != null ? ' (Hype meter ' + status.hype + '%)' : '');
    await this.secure.post(
      me,
      target.id,
      keys,
      body,
      photo ? [{ photo }] : [],
      {},
      undefined,
      current,
    );
    return true;
  }
  private readonly notify = inject(NotifyService);

  protected readonly durations = OUT_DURATIONS;
  protected readonly mode = signal<OutMode>('out');
  protected readonly minutes = signal(120);
  /** Drunk-o-meter 0–100, or null = none. */
  protected readonly tipsy = signal<number | null>(null);
  protected readonly hype = signal<number | null>(null);
  protected readonly preview = signal<string | null>(null);
  protected readonly posting = signal(false);
  protected note = '';
  private photo: ShrunkPhoto | null = null;

  protected async picked(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      this.photo = await shrinkPhoto(file);
      this.clearPreview();
      this.preview.set(URL.createObjectURL(this.photo.blob));
    } catch (err) {
      this.notify.error(err, 'Could not use that photo.');
    }
  }

  protected clearPhoto(): void {
    this.photo = null;
    this.clearPreview();
  }

  private clearPreview(): void {
    const url = this.preview();
    if (url) URL.revokeObjectURL(url);
    this.preview.set(null);
  }

  protected async post(): Promise<void> {
    const clubId = this.club.clubId();
    const me = this.poster;
    if (!clubId || !me || this.posting()) return;
    const target = this.alsoSend ? this.destination() : null;
    const photo = this.photo;
    const revision = this.secure.revision();
    this.posting.set(true);
    try {
      const status = await this.outs.start(
        clubId,
        me,
        this.mode(),
        this.note,
        this.minutes(),
        photo,
        this.tipsy(),
        this.hype(),
      );
      // Status and optional chat copy have separate delivery guarantees. Never
      // repeat the club post or downgrade to plaintext if the second step fails.
      if (target) {
        const sent = await this.sendCopy(me, target, status, photo, revision).catch(() => false);
        if (this.auth.user()?.id === me) {
          if (sent) this.notify.success('Posted and sent to ' + target.name + '.');
          else
            this.notify.error(
              null,
              'Status posted. Could not confirm the chat copy. Check ' +
                target.name +
                ' and your chat keys.',
            );
        }
      } else
        this.notify.success(
          status.pushed
            ? 'Posted. Everyone has been told.'
            : 'Posted. (No new notification: you sent one less than 2 hours ago.)',
        );
      this.clearPreview();
      this.ref.dismiss(status);
    } catch (e) {
      this.notify.error(e, 'Could not post it.');
    } finally {
      this.posting.set(false);
    }
  }
}
