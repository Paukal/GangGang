import { chatNow } from './chat-clock';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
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
  imports: [ChatPhotos, VoiceNote, MatIconModule, Emoji],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (content(); as item) {
      @if (item.earlierKey) {
        <small>Signed with an earlier key</small>
      } @else if (item.unverified) {
        <small>Unverified sender key</small>
      }
      @if (media(); as files) {
        @if (files[0].audio) {
          <app-voice-note
            [localUrl]="files[0].url"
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
        @if (item.size) {
          <span class="chat-big" [attr.data-size]="item.size">
            <app-emoji [value]="item.text" />
          </span>
        } @else {
          <!-- prettier-ignore -->
          <span dir="auto" translate="no" [class.chat-cemoji-only]="onlyClubEmoji()">@for (part of textParts(); track $index) {@if (part.href) {<a class="chat-link" [href]="part.href" target="_blank" rel="noopener noreferrer" (pointerdown)="$event.stopPropagation()" (click)="$event.stopPropagation()" (dblclick)="$event.stopPropagation()">{{ part.text }}</a>} @else if (part.url) {<img class="chat-cemoji" [src]="part.url" [alt]="part.text" [title]="part.text" draggable="false" />} @else {{{ part.text }}}}</span>
        }
      }
    } @else if (locked()) {
      <button
        type="button"
        class="chat-mention"
        (pointerdown)="$event.stopPropagation()"
        (click)="keys.emit()"
      >
        <mat-icon inline>lock</mat-icon>
        Can't open · Check keys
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
  private readonly userId = computed(() => this.auth.user()?.id ?? null);
  readonly row = input.required<Message>();
  readonly keys = output<void>();
  private readonly opened = signal<{
    content: Opened;
    user: string;
    row: Message;
    revision: number;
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
  private generation = 0;

  constructor() {
    effect((onCleanup) => {
      this.service.readerRevision();
      const revision = this.service.revision();
      const user = this.userId();
      const row = this.row();
      const generation = ++this.generation;
      this.opened.set(null);
      this.media.set(null);
      this.loading.set(false);
      this.failed.set(false);
      this.locked.set(false);
      onCleanup(() => {
        this.generation++;
        for (const item of this.media() ?? []) URL.revokeObjectURL(item.url);
      });
      if (!user) return;
      void this.service
        .open(user, row)
        .then((value) => {
          if (this.generation === generation)
            this.opened.set({ content: value, user, row, revision });
        })
        .catch(() => {
          if (this.generation === generation) this.locked.set(true);
        });
    });
  }

  protected async showFiles(item: Opened) {
    const user = this.userId();
    if (!user || item !== this.content() || this.loading()) return;
    const generation = this.generation;
    this.loading.set(true);
    try {
      const blobs = await Promise.all(item.files.map((f) => this.service.download(user, f)));
      if (generation !== this.generation || item !== this.content()) return;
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
