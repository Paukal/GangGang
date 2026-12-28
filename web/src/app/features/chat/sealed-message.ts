import { HistoryUnavailable, MessageNotShared } from './history.data';
import { chatNow } from './chat-clock';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  TemplateRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { LocationCard } from './location-card';
import { MatIconModule } from '@angular/material/icon';
import { ChatPhotos, type LocalMedia } from './chat-photos';
import { VoiceNote } from './voice-note';
import type { Message } from './chat.data';
import { SealedChatService, type Opened } from './sealed-chat.service';
import { AuthService } from '../../core/auth.service';
import { ClubEmojiService } from '../emoji/club-emoji.service';
import { Emoji } from '../emoji/emoji';
import { linkParts } from './chat-text';

@Component({
  selector: 'app-sealed-message',
  imports: [LocationCard, NgTemplateOutlet, ChatPhotos, VoiceNote, MatIconModule, Emoji],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (content(); as item) {
      @if (item.earlierKey) {
        <small>Opened with an earlier key</small>
      }
      @if (item.historicalSender) {
        <small>Unverified former member</small>
      }
      @if (item.forwarded) {
        <small>Forwarded</small>
      }
      @if (item.location; as loc) {
        <app-location-card
          [privateMap]="true"
          [lat]="loc.lat"
          [lng]="loc.lng"
          [at]="loc.at"
          [liveUntil]="row().sealed_live_until"
          [mine]="row().sender_id === userId()"
          (stop)="stop.emit()"
        />
      }
      @if (media(); as files) {
        @if (files[0].audio) {
          <app-voice-note
            [localUrl]="files[0].url"
            [unplayed]="unplayed()"
            [playedLabel]="playedLabel()"
            (played)="played.emit()"
            [duration]="files[0].duration ?? 0"
            [peaks]="files[0].peaks ?? ''"
          />
        } @else {
          <app-chat-photos [local]="files" />
        }
      } @else if (item.files.length) {
        <button
          type="button"
          class="chat-mention"
          [disabled]="loading()"
          (pointerdown)="$event.stopPropagation()"
          (click)="showFiles(item)"
        >
          <mat-icon inline>lock</mat-icon>
          {{
            loading()
              ? 'Opening…'
              : failed()
                ? 'Retry attachment'
                : item.files[0].mime.startsWith('audio/')
                  ? 'Open voice note'
                  : item.files[0].mime.startsWith('video/')
                    ? 'Open video'
                    : 'Open photos'
          }}
        </button>
      }
      @if (item.text) {
        @if (item.mentions?.length && rich()) {
          <ng-container *ngTemplateOutlet="rich(); context: { $implicit: item }" />
        } @else if (item.size) {
          <span class="chat-big" [attr.data-size]="item.size">
            <app-emoji [value]="item.text" />
          </span>
        } @else {
          <!-- prettier-ignore -->
          <span dir="auto" translate="no" [class.chat-cemoji-only]="onlyClubEmoji()">@for (part of textParts(); track $index) {@if (part.href) {<a class="chat-link" [href]="part.href" target="_blank" rel="noopener noreferrer" (pointerdown)="$event.stopPropagation()" (click)="$event.stopPropagation()" (dblclick)="$event.stopPropagation()">{{ part.text }}</a>} @else if (part.url) {<img class="chat-cemoji" [src]="part.url" [alt]="part.text" [title]="part.text" draggable="false" />} @else {{{ part.text }}}}</span>
        }
      }
    } @else if (notShared()) {
      <small>This message wasn’t shared with you.</small>
    } @else if (locked() && needsRestore()) {
      <small>Locked message</small>
    } @else if (locked() && !openingChat()) {
      @let label =
        pendingHistory()
          ? null
          : 'Unavailable on this device. Open chat backup and key verification';
      <button
        type="button"
        class="chat-mention"
        [attr.aria-label]="label"
        [attr.title]="label"
        (pointerdown)="$event.stopPropagation()"
        (click)="pendingHistory() ? retryHistory() : keys.emit()"
      >
        <mat-icon inline>lock</mat-icon>
        {{ pendingHistory() ? 'Retry history' : 'Unavailable on this device' }}
      </button>
    } @else {
      <span>Opening…</span>
    }
  `,
  styles: `
    :host {
      display: grid;
      min-inline-size: 0;
      gap: 6px;
    }
    .chat-mention {
      justify-self: start;
      min-block-size: 32px;
    }
    span {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
  `,
})
export class SealedMessage {
  private readonly service = inject(SealedChatService);
  private readonly auth = inject(AuthService);
  private readonly clubEmoji = inject(ClubEmojiService);
  protected readonly userId = computed(() => this.auth.user()?.id ?? null);
  readonly row = input.required<Message>();
  readonly openingChat = input(false);
  readonly needsRestore = input(false);
  readonly keys = output<void>();
  readonly stop = output<void>();
  readonly played = output<void>();
  readonly unplayed = input(false);
  readonly playedLabel = input<string | null>(null);
  readonly rich = input<TemplateRef<{ $implicit: Opened }> | null>(null);
  private readonly host = inject(ElementRef<HTMLElement>);
  openedContent() {
    return this.content();
  }
  private readonly opened = signal<{
    content: Opened;
    user: string;
    row: Message;
    revision: number;
    verification: number;
  } | null>(null);
  protected readonly content = computed(() => {
    const opened = this.opened();
    return opened &&
      opened.user === this.userId() &&
      opened.row === this.row() &&
      opened.revision === this.service.revision()
      ? opened.content
      : null;
  });
  protected readonly textParts = computed(() =>
    linkParts(this.content()?.text ?? '').flatMap(
      (part): { text: string; href?: string; url?: string | null }[] =>
        part.href ? [part] : this.clubEmoji.parts(part.text),
    ),
  );
  protected readonly onlyClubEmoji = computed(() => {
    const parts = this.textParts().filter((part) => part.text.trim());
    return parts.length > 0 && parts.every((part) => !!part.url);
  });

  copyableText(): string | null {
    const row = this.row();
    if (row.deleted_at || (row.expires_at && Date.parse(row.expires_at) <= chatNow())) return null;
    return this.content()?.text || null;
  }
  protected readonly media = signal<LocalMedia[] | null>(null);
  protected readonly loading = signal(false);
  protected readonly failed = signal(false);
  protected readonly locked = signal(false);
  protected readonly pendingHistory = signal(false);
  protected readonly notShared = signal(false);
  private resume?: () => void;
  retryHistory() {
    this.resume?.();
  }
  private generation = 0;

  private resetContent() {
    this.generation++;
    for (const item of this.media() ?? []) URL.revokeObjectURL(item.url);
    this.opened.set(null);
    this.media.set(null);
    this.loading.set(false);
    this.failed.set(false);
    this.locked.set(false);
    this.notShared.set(false);
    this.pendingHistory.set(false);
  }

  constructor() {
    // Load media as it scrolls into view. A failed download retains a retry button.
    effect((onCleanup) => {
      const item = this.content();
      if (
        !item?.files.length ||
        typeof IntersectionObserver === 'undefined' ||
        this.failed() ||
        this.media()
      )
        return;
      const observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          void this.showFiles(item);
        }
      });
      observer.observe(this.host.nativeElement);
      onCleanup(() => observer.disconnect());
    });
    // Only identity, account and row changes invalidate the open files.
    effect((onCleanup) => {
      this.service.revision();
      this.userId();
      this.row();
      onCleanup(() => this.resetContent());
    });
    effect((onCleanup) => {
      this.service.readerRevision();
      const verification = this.service.verificationRevision();
      const revision = this.service.revision();
      const user = this.userId();
      const row = this.row();
      if (!user) return;
      // A returning member's new pin must supersede a historical fallback.
      const current = untracked(() => this.content());
      if (
        current &&
        !current.historicalSender &&
        untracked(this.opened)?.verification === verification
      )
        return;
      let active = true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const delays = [2000, 8000, 30000];
      const valid = () =>
        active &&
        user === this.userId() &&
        revision === this.service.revision() &&
        row === this.row() &&
        !row.deleted_at &&
        (!row.expires_at || Date.parse(row.expires_at) > chatNow());
      const clear = () => {
        clearTimeout(timer);
        this.resume = undefined;
      };
      onCleanup(() => {
        active = false;
        clear();
      });
      const attempt = () => {
        clear();
        if (!valid()) return;
        void this.service
          .open(user, row)
          .then((value) => {
            if (!valid()) return;
            this.locked.set(false);
            this.notShared.set(false);
            this.pendingHistory.set(false);
            this.opened.set({ content: value, user, row, revision, verification });
          })
          .catch((error) => {
            if (!valid()) return;
            this.resetContent();
            this.locked.set(true);
            this.notShared.set(error instanceof MessageNotShared);
            if (!(error instanceof HistoryUnavailable) || row.view_once || row.expires_at) return;
            this.pendingHistory.set(true);
            this.resume = attempt;
            const delay = delays.shift();
            if (delay)
              timer = setTimeout(() => {
                if (navigator.onLine && document.visibilityState === 'visible') attempt();
              }, delay);
          });
      };
      untracked(attempt);
    });
  }

  protected async showFiles(item: Opened) {
    const user = this.userId();
    if (!user || item !== this.content() || this.loading()) return;
    const generation = this.generation;
    this.loading.set(true);
    try {
      const blobs = await Promise.all(item.files.map((f) => this.service.download(user, f)));
      if (generation !== this.generation || !this.content()) return;
      this.media.set(
        item.files.map((file, i) => ({
          url: URL.createObjectURL(blobs[i]),
          w: file.w,
          h: file.h,
          duration: file.duration,
          poster: file.poster,
          peaks: file.peaks,
          audio: file.mime.startsWith('audio/'),
        })),
      );
    } catch {
      if (generation === this.generation) this.failed.set(true);
    } finally {
      if (generation === this.generation) this.loading.set(false);
    }
  }
}
