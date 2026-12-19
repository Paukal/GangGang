import { ChangeDetectionStrategy, Component, inject, signal, viewChild } from '@angular/core';
import { EmojiCrop } from './emoji-crop';
import { FormsModule } from '@angular/forms';
import { MAT_BOTTOM_SHEET_DATA, MatBottomSheetRef } from '@angular/material/bottom-sheet';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { NotifyService } from '../../core/notify.service';
import { confirmAction } from '../../shared/ui/confirm-dialog';
import {
  ClubEmojiService,
  MAX_CLUB_EMOJI,
  suggestName,
  type ClubEmoji,
} from './club-emoji.service';

export interface ClubEmojiSheetData {
  clubId: string;
  myId: string;
  isAdmin: boolean;
}

/** The club's emoji: tap one to use it, add your own from a photo or GIF, long-press to remove. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmojiCrop, FormsModule, MatButtonModule, MatIconModule, MatProgressSpinnerModule],
  template: `
    <div class="head">
      <h2>Club emoji</h2>
      <span class="count">{{ emoji.list().length }} / {{ max }}</span>
    </div>

    @if (adding(); as a) {
      <form class="add" [class.cropping]="!a.gif" (ngSubmit)="save()">
        @if (a.gif) {
          <img class="preview" [src]="a.url" alt="New emoji preview" />
        } @else {
          <app-emoji-crop class="crop" [src]="a.url" />
        }
        <label class="name">
          <span>Name</span>
          <span class="code">
            :
            <input
              name="name"
              [(ngModel)]="name"
              maxlength="32"
              autocomplete="off"
              autocapitalize="off"
              spellcheck="false"
              aria-label="Emoji name"
            />
            :
          </span>
          <small>
            Letters, numbers and _. Type :{{ cleanName() || 'name' }}: in a message to use it.
          </small>
        </label>
        <div class="actions">
          <button mat-button type="button" (click)="cancelAdd()">Cancel</button>
          <button mat-flat-button type="submit" [disabled]="saving() || !cleanName()">
            @if (saving()) {
              <mat-spinner diameter="18" />
            } @else {
              Add
            }
          </button>
        </div>
      </form>
    } @else {
      <div class="grid" role="list">
        @for (e of emoji.list(); track e.id) {
          <button
            type="button"
            class="cell"
            role="listitem"
            [title]="':' + e.name + ':'"
            [attr.aria-label]="'Use :' + e.name + ':'"
            (click)="use(e)"
            (contextmenu)="$event.preventDefault(); askRemove(e)"
            (pointerdown)="pressStart(e)"
            (pointerup)="pressEnd()"
            (pointerleave)="pressEnd()"
          >
            @if (e.url) {
              <img [src]="e.url" [alt]="':' + e.name + ':'" draggable="false" />
            } @else {
              <mat-icon>broken_image</mat-icon>
            }
          </button>
        }
        @if (emoji.list().length < max) {
          <button type="button" class="cell add-cell" (click)="file.click()" aria-label="Add emoji">
            <mat-icon>add_photo_alternate</mat-icon>
          </button>
        }
      </div>
      @if (!emoji.list().length) {
        <p class="hint">No club emoji yet. Add one from a photo or an animated GIF.</p>
      } @else {
        <p class="hint">Tap to use · long-press to remove one you added</p>
      }
    }
    <input
      #file
      type="file"
      accept="image/png,image/jpeg,image/webp,image/gif"
      hidden
      (change)="picked($event)"
    />
  `,
  styles: `
    :host {
      display: block;
      padding: 4px 4px 12px;
      user-select: none;
      -webkit-user-select: none;
      -webkit-touch-callout: none;
    }
    .head {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      margin-block-end: 8px;
    }
    h2 {
      margin: 0;
      font: var(--mat-sys-title-medium);
    }
    .count {
      font: var(--mat-sys-label-medium);
      color: var(--mat-sys-on-surface-variant);
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(52px, 1fr));
      gap: 6px;
      max-block-size: 45vh;
      overflow-y: auto;
    }
    .cell {
      display: grid;
      place-items: center;
      aspect-ratio: 1;
      padding: 6px;
      border: none;
      border-radius: 12px;
      background: var(--mat-sys-surface-container-high);
      color: var(--mat-sys-on-surface-variant);
      cursor: pointer;
    }
    .cell img {
      inline-size: 100%;
      block-size: 100%;
      object-fit: contain;
    }
    .add-cell {
      border: 2px dashed var(--mat-sys-outline-variant);
      background: none;
    }
    .hint {
      margin: 10px 0 0;
      font: var(--mat-sys-body-small);
      color: var(--mat-sys-on-surface-variant);
    }
    .add {
      display: grid;
      grid-template-columns: 72px minmax(0, 1fr);
      gap: 12px 16px;
      align-items: start;
    }
    .add.cropping {
      grid-template-columns: minmax(0, 1fr);
    }
    .crop {
      justify-self: center;
    }
    .preview {
      inline-size: 72px;
      block-size: 72px;
      object-fit: contain;
      border-radius: 12px;
      background: var(--mat-sys-surface-container-high);
    }
    .name {
      display: grid;
      gap: 4px;
      font: var(--mat-sys-label-large);
    }
    .code {
      display: flex;
      align-items: center;
      gap: 2px;
      font: var(--mat-sys-body-large);
    }
    .code input {
      flex: 1;
      min-inline-size: 0;
      block-size: 40px;
      padding: 0 10px;
      border: 1px solid var(--mat-sys-outline);
      border-radius: 8px;
      background: transparent;
      color: var(--mat-sys-on-surface);
      font: inherit;
      user-select: text;
      -webkit-user-select: text;
    }
    small {
      font: var(--mat-sys-body-small);
      color: var(--mat-sys-on-surface-variant);
    }
    .actions {
      grid-column: 1 / -1;
      display: flex;
      justify-content: flex-end;
      gap: 8px;
    }
  `,
})
export class ClubEmojiSheet {
  protected readonly data = inject<ClubEmojiSheetData>(MAT_BOTTOM_SHEET_DATA);
  private readonly ref = inject(MatBottomSheetRef<ClubEmojiSheet, string>);
  private readonly dialog = inject(MatDialog);
  private readonly notify = inject(NotifyService);
  protected readonly emoji = inject(ClubEmojiService);
  protected readonly max = MAX_CLUB_EMOJI;

  protected readonly adding = signal<{ file: File; url: string; gif: boolean } | null>(null);
  private readonly cropper = viewChild(EmojiCrop);
  protected readonly saving = signal(false);
  protected name = '';
  private pressTimer: ReturnType<typeof setTimeout> | null = null;
  private pressed = false;

  constructor() {
    void this.emoji
      .load(this.data.clubId)
      .catch((e) => this.notify.error(e, 'Could not load club emoji.'));
    this.ref.afterDismissed().subscribe(() => this.revoke());
  }

  protected cleanName(): string {
    return this.name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '')
      .slice(0, 32);
  }

  protected use(e: ClubEmoji): void {
    if (this.pressed) {
      this.pressed = false;
      return;
    }
    this.ref.dismiss(`:${e.name}:`);
  }

  protected pressStart(e: ClubEmoji): void {
    this.pressEnd();
    this.pressTimer = setTimeout(() => {
      this.pressed = true;
      void this.askRemove(e);
    }, 550);
  }

  protected pressEnd(): void {
    if (this.pressTimer) clearTimeout(this.pressTimer);
    this.pressTimer = null;
  }

  protected async askRemove(e: ClubEmoji): Promise<void> {
    this.pressEnd();
    if (e.created_by !== this.data.myId && !this.data.isAdmin) {
      this.notify.success('Only whoever added it (or an admin) can remove it.');
      return;
    }
    const ok = await confirmAction(this.dialog, {
      title: `Remove :${e.name}:?`,
      message: 'Messages that used it will show its name instead.',
      confirmLabel: 'Remove',
      destructive: true,
    });
    if (!ok) return;
    try {
      await this.emoji.remove(this.data.clubId, e.id);
    } catch (err) {
      this.notify.error(err, 'Could not remove the emoji.');
    }
  }

  protected picked(ev: Event): void {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    this.revoke();
    this.name = suggestName(file.name);
    this.adding.set({ file, url: URL.createObjectURL(file), gif: file.type === 'image/gif' });
  }

  protected cancelAdd(): void {
    this.revoke();
  }

  protected async save(): Promise<void> {
    const a = this.adding();
    const name = this.cleanName();
    if (!a || !name || this.saving()) return;
    this.saving.set(true);
    try {
      const cropped = a.gif ? undefined : await this.cropper()?.crop();
      await this.emoji.add(this.data.clubId, a.file, name, cropped);
      this.notify.success(`Added :${name}:`);
      this.revoke();
    } catch (e) {
      this.notify.error(e, 'Could not add the emoji.');
    } finally {
      this.saving.set(false);
    }
  }

  private revoke(): void {
    const a = this.adding();
    if (a) URL.revokeObjectURL(a.url);
    this.adding.set(null);
  }
}
