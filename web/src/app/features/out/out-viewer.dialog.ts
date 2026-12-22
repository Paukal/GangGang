import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { RouterLink } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { displayName } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { Avatar } from '../../shared/ui/avatar';
import { ChatData } from '../chat/chat.data';
import type { MemberRow } from '../members/members.data';
import { DrunkMeter } from './drunk-meter';
import { OUT_ICON, OutService, outUntilLabel, type OutAnswer, type OutStatus } from './out.service';

export interface OutViewerData {
  /** The statuses to page through, and where to start. */
  statuses: OutStatus[];
  index: number;
  members: ReadonlyMap<string, MemberRow>;
}

/** A status full screen, like a story: photo, where/what, and "I'm coming" / "Can't today". */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, MatButtonModule, MatIconModule, RouterLink, DrunkMeter],
  template: `
    @if (status(); as s) {
      <div class="story" [class.has-photo]="!!photoUrl()">
        @if (photoUrl(); as url) {
          <img class="bg" [src]="url" alt="" />
        }
        <div class="shade"></div>

        <div class="top">
          @if (data.statuses.length > 1) {
            <div class="bars" aria-hidden="true">
              @for (x of data.statuses; track x.id; let i = $index) {
                <span [class.done]="i <= index()"></span>
              }
            </div>
          }
          <div class="who">
            <a
              class="who-link"
              [routerLink]="['/members', s.user_id]"
              [attr.aria-label]="'Profile of ' + name(s.user_id)"
              (click)="ref.close()"
            >
              <app-avatar
                [path]="member(s.user_id)?.profile?.avatar_path ?? null"
                [url]="member(s.user_id)?.profile?.avatar_url ?? null"
                [name]="name(s.user_id)"
                [size]="36"
              />
              <span class="who-text">
                <strong>{{ s.user_id === me() ? 'You' : name(s.user_id) }}</strong>
                <span>{{ icon(s) }} {{ s.mode === 'out' ? 'Out' : 'Free' }} · {{ until(s) }}</span>
              </span>
            </a>
            <button mat-icon-button type="button" aria-label="Close" (click)="ref.close()">
              <mat-icon>close</mat-icon>
            </button>
          </div>
        </div>

        <!-- Tap the left or right side to go back or forward. -->
        @if (data.statuses.length > 1) {
          <button type="button" class="nav prev" aria-label="Previous" (click)="go(-1)"></button>
          <button type="button" class="nav next" aria-label="Next" (click)="go(1)"></button>
        }

        <div class="middle">
          <p class="note">
            {{ s.note || (s.mode === 'out' ? "I'm out!" : "I'm free, who's in?") }}
          </p>
          @if (s.tipsy !== null) {
            <app-drunk-meter class="meter" [value]="s.tipsy" [emojiCode]="s.tipsy_emoji" />
            @if (s.user_id === me()) {
              <input
                class="meter-slider"
                type="range"
                min="0"
                max="100"
                step="5"
                aria-label="Change how drunk you are, in percent"
                [value]="s.tipsy"
                (change)="setTipsy(s, +$any($event.target).value)"
              />
            }
          }
          @if (s.hype !== null) {
            <app-drunk-meter
              class="meter"
              kind="hype"
              [value]="s.hype"
              [emojiCode]="s.hype_emoji"
            />
            @if (s.user_id === me()) {
              <input
                class="meter-slider"
                type="range"
                min="0"
                max="100"
                step="5"
                aria-label="Change how hyped you are, in percent"
                [value]="s.hype"
                (change)="setHype(s, +$any($event.target).value)"
              />
            }
          }
        </div>

        <div class="bottom">
          @if (coming(s).length) {
            <p class="coming">
              <mat-icon aria-hidden="true">directions_walk</mat-icon>
              Coming: {{ coming(s).join(', ') }}
            </p>
          }
          @if (s.user_id === me()) {
            <div class="buttons">
              <a mat-stroked-button routerLink="/chat/weekly" (click)="ref.close()">Meet chat</a>
              <button mat-flat-button type="button" (click)="end(s)">End now</button>
            </div>
          } @else {
            <div class="buttons">
              <button
                mat-flat-button
                type="button"
                class="answer"
                [class.on]="mine(s) === 'coming'"
                [attr.aria-pressed]="mine(s) === 'coming'"
                (click)="answer(s, 'coming')"
              >
                🙌 I'm coming
              </button>
              <button
                mat-stroked-button
                type="button"
                class="answer"
                [class.on]="mine(s) === 'cant'"
                [attr.aria-pressed]="mine(s) === 'cant'"
                (click)="answer(s, 'cant')"
              >
                Can't today
              </button>
            </div>
            <a class="chat-link" routerLink="/chat/weekly" (click)="ref.close()">
              Reply in the Meet chat
            </a>
          }
        </div>
      </div>
    }
  `,
  styles: `
    :host {
      display: block;
      block-size: 100%;
    }
    .story {
      position: relative;
      block-size: 100%;
      overflow: hidden;
      color: var(--mat-sys-on-primary-container);
      background: linear-gradient(
        160deg,
        var(--mat-sys-primary-container),
        var(--mat-sys-tertiary-container)
      );
      display: flex;
      flex-direction: column;
    }
    .bg {
      position: absolute;
      inset: 0;
      inline-size: 100%;
      block-size: 100%;
      object-fit: cover;
    }
    /* On a photo: theme-coloured fades top and bottom keep the text readable. */
    .has-photo {
      color: var(--mat-sys-on-surface);
    }
    .has-photo .shade {
      position: absolute;
      inset: 0;
      background: linear-gradient(
        to bottom,
        color-mix(in srgb, var(--mat-sys-surface) 80%, transparent),
        transparent 25%,
        transparent 55%,
        color-mix(in srgb, var(--mat-sys-surface) 85%, transparent)
      );
    }
    .top,
    .middle,
    .bottom {
      position: relative;
      z-index: 2;
      padding: 12px 16px;
    }
    .top {
      padding-block-start: max(12px, env(safe-area-inset-top));
    }
    .bars {
      display: flex;
      gap: 4px;
      margin-block-end: 10px;
      span {
        flex: 1;
        block-size: 3px;
        border-radius: 2px;
        background: color-mix(in srgb, currentColor 35%, transparent);
        &.done {
          background: currentColor;
        }
      }
    }
    .who {
      display: flex;
      align-items: center;
      gap: 10px;
      button {
        color: inherit;
        margin-inline-start: auto;
      }
    }
    .who-link {
      display: flex;
      align-items: center;
      gap: 10px;
      min-inline-size: 0;
      color: inherit;
      text-decoration: none;
    }
    .who-text {
      display: flex;
      flex-direction: column;
      min-inline-size: 0;
      font: var(--mat-sys-body-small);
      strong {
        font: var(--mat-sys-title-small);
      }
    }
    .middle {
      flex: 1;
      display: grid;
      place-items: center;
      pointer-events: none;
    }
    .note {
      margin: 0;
      max-inline-size: 100%;
      text-align: center;
      overflow-wrap: anywhere;
      font: var(--mat-sys-headline-small);
      text-shadow: 0 1px 6px var(--mat-sys-surface);
    }
    .meter {
      inline-size: min(100%, 300px);
      margin-block-start: 14px;
      padding: 10px 14px 12px;
      border-radius: 16px;
      background: color-mix(in srgb, var(--mat-sys-surface) 55%, transparent);
    }
    .meter-slider {
      inline-size: min(100%, 300px);
      margin-block-start: 6px;
      accent-color: var(--mat-sys-primary);
    }
    .has-photo .middle {
      place-items: end center;
    }
    .nav {
      position: absolute;
      inset-block: 90px 170px;
      z-index: 1;
      inline-size: 35%;
      border: 0;
      background: none;
      cursor: pointer;
    }
    .prev {
      inset-inline-start: 0;
    }
    .next {
      inset-inline-end: 0;
    }
    .bottom {
      display: grid;
      gap: 10px;
      padding-block-end: max(16px, env(safe-area-inset-bottom));
    }
    .coming {
      display: flex;
      align-items: center;
      gap: 6px;
      margin: 0;
      font: var(--mat-sys-body-medium);
    }
    .buttons {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
      > * {
        white-space: nowrap;
        padding-inline: 8px;
      }
    }
    .buttons .mat-mdc-outlined-button {
      color: inherit;
      border-color: currentColor;
      background: color-mix(in srgb, var(--mat-sys-surface) 40%, transparent);
    }
    .answer.on.mat-mdc-outlined-button {
      background: var(--mat-sys-secondary-container);
      color: var(--mat-sys-on-secondary-container);
    }
    .answer.on.mat-mdc-unelevated-button {
      outline: 2px solid currentColor;
      outline-offset: 2px;
    }
    .chat-link {
      justify-self: center;
      color: inherit;
      font: var(--mat-sys-label-large);
    }
  `,
})
export class OutViewerDialog {
  protected readonly data = inject<OutViewerData>(MAT_DIALOG_DATA);
  protected readonly ref = inject(MatDialogRef<OutViewerDialog>);
  private readonly outs = inject(OutService);
  private readonly chat = inject(ChatData);
  private readonly auth = inject(AuthService);
  private readonly notify = inject(NotifyService);

  protected readonly me = computed(() => this.auth.user()?.id ?? null);
  protected readonly index = signal(this.data.index);
  /** The shown status, with live answers when it's still active. */
  protected readonly status = computed(() => {
    const s = this.data.statuses[this.index()];
    return s ? (this.outs.active().find((x) => x.id === s.id) ?? s) : null;
  });
  protected readonly photoUrl = signal<string | null>(null);
  private readonly photo = computed(
    () => {
      const status = this.status();
      const photo = status?.photo as { path: string; bucket?: string } | null;
      if (!status || !photo?.path) return null;
      return { id: status.id, path: photo.path, bucket: photo.bucket, until: status.until };
    },
    {
      equal: (a, b) =>
        a?.id === b?.id && a?.path === b?.path && a?.bucket === b?.bucket && a?.until === b?.until,
    },
  );

  constructor() {
    const viewer = this.me();
    const isActive = computed(() => {
      const current = this.status();
      return !!current && this.outs.byUser().get(current.user_id)?.id === current.id;
    });
    effect((onCleanup) => {
      this.photoUrl.set(null);
      if (!viewer || viewer !== this.me()) {
        this.ref.close();
        return;
      }
      const photo = this.photo();
      if (!photo) return;
      const expires = Date.parse(photo.until);
      if (photo.bucket === 'out-photos' && (!isActive() || !(expires > Date.now()))) return;
      let active = true;
      let local: string | undefined;
      const clear = () => {
        active = false;
        if (local) URL.revokeObjectURL(local);
        local = undefined;
        this.photoUrl.set(null);
      };
      const timeout =
        photo.bucket === 'out-photos' ? setTimeout(clear, expires - Date.now()) : undefined;
      onCleanup(() => {
        clearTimeout(timeout);
        clear();
      });
      const current = () => active && this.me() === viewer && this.photo() === photo;
      if (photo.bucket === 'out-photos') {
        void this.outs.statusPhoto(photo.path).then((blob) => {
          if (!blob || !current() || !(expires > Date.now()) || !isActive()) return;
          local = URL.createObjectURL(blob);
          this.photoUrl.set(local);
        });
      } else {
        // Older statuses share the photo with their Meet chat post.
        void this.chat.photoUrl(photo.path).then((url) => {
          if (current()) this.photoUrl.set(url);
        });
      }
    });
  }

  protected member(id: string): MemberRow | undefined {
    return this.data.members.get(id);
  }
  protected name(id: string): string {
    const m = this.member(id);
    return m ? displayName(m.profile) : 'Former member';
  }
  protected icon(s: OutStatus): string {
    return OUT_ICON[s.mode as 'out' | 'free'] ?? '🍻';
  }
  protected until(s: OutStatus): string {
    return outUntilLabel(s);
  }
  protected coming(s: OutStatus): string[] {
    return s.responses
      .filter((r) => r.answer === 'coming')
      .map((r) => (r.user_id === this.me() ? 'You' : this.name(r.user_id)));
  }
  protected mine(s: OutStatus): OutAnswer | null {
    return s.responses.find((r) => r.user_id === this.me())?.answer ?? null;
  }

  protected async setTipsy(s: OutStatus, value: number): Promise<void> {
    try {
      await this.outs.setTipsy(s.id, value);
    } catch (e) {
      this.notify.error(e, 'Could not update the drunk-o-meter.');
    }
  }

  protected async setHype(s: OutStatus, value: number): Promise<void> {
    try {
      await this.outs.setHype(s.id, value);
    } catch (e) {
      this.notify.error(e, 'Could not update the hype meter.');
    }
  }

  protected go(step: number): void {
    const next = this.index() + step;
    if (next < 0) return;
    if (next >= this.data.statuses.length) {
      this.ref.close();
      return;
    }
    this.index.set(next);
  }

  protected async answer(s: OutStatus, answer: OutAnswer): Promise<void> {
    const me = this.me();
    if (!me) return;
    try {
      await this.outs.respond(s.id, me, this.mine(s) === answer ? null : answer);
    } catch (e) {
      this.notify.error(e, 'Could not save your answer.');
    }
  }

  protected async end(s: OutStatus): Promise<void> {
    try {
      await this.outs.end(s.id);
      this.ref.close();
      this.notify.undoable('Your story was removed', () =>
        this.outs.reopen(s.id).catch((e) => this.notify.error(e, 'Could not bring it back.')),
      );
    } catch (e) {
      this.notify.error(e, 'Could not end it.');
    }
  }
}

/** Opens statuses full screen, starting at `index`. */
export function openOutViewer(dialog: MatDialog, data: OutViewerData): void {
  dialog.open(OutViewerDialog, {
    data,
    maxWidth: '100vw',
    maxHeight: '100dvh',
    width: '100vw',
    height: '100dvh',
    panelClass: 'photo-viewer-panel',
    ariaLabel: 'Spontaneous plans',
  });
}
