import { chatNow, messageDeadline } from './chat-clock';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogModule,
  MatDialogRef,
} from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { openPhotoViewer, type ViewerItem } from '../../shared/ui/photo-viewer';
import { AuthService } from '../../core/auth.service';
import { ChatData, photosOf, type Message } from './chat.data';
import { SealedChatService, isSealed, type Opened } from './sealed-chat.service';

export interface ChannelMediaData {
  channelId: string;
  title: string;
  direct?: boolean;
  expiresAt?: string | null;
  clearsMessages?: boolean;
  membersOnly?: () => boolean;
  accessible?: () => boolean;
  recipient?: () => boolean;
}

const PAGE = 30;

type Media = {
  path: string;
  messageId: string;
  expires: number;
  video: boolean;
  poster?: string;
  sealed?: Opened['files'][number];
};

/** Channel ⋮ → Media: every photo and video posted in this chat, newest first. Tap to view. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatDialogModule, MatButtonModule, MatIconModule, MatProgressSpinnerModule],
  template: `
    <h2 mat-dialog-title>Media · {{ data.title }}</h2>
    <mat-dialog-content>
      @if (photos().length) {
        <div class="grid">
          @for (p of photos(); track p.messageId + '/' + p.path; let i = $index) {
            <button
              type="button"
              class="thumb"
              (click)="open(p)"
              [disabled]="opening()"
              [attr.aria-label]="(p.video ? 'Play video ' : 'Open photo ') + (i + 1)"
            >
              @if (p.video && p.poster) {
                <img [src]="p.poster" alt="" />
                <mat-icon class="badge" aria-hidden="true">play_circle</mat-icon>
              } @else if (urls()[p.path]; as url) {
                <img [src]="url" alt="" loading="lazy" referrerpolicy="no-referrer" />
              } @else if (p.sealed) {
                <mat-icon aria-hidden="true">
                  {{ p.video ? 'play_circle' : 'photo_library' }}
                </mat-icon>
              }
            </button>
          }
        </div>
      } @else if (!loading() && !failed() && !locked() && !more()) {
        <p class="empty">
          <mat-icon aria-hidden="true">photo_library</mat-icon>
          No photos or videos in this chat yet.
        </p>
      }
      @if (loading()) {
        <div class="spinner"><mat-spinner diameter="32" /></div>
      } @else if (more()) {
        <button mat-button type="button" class="more" (click)="load()">Show older</button>
      }
      @if (locked()) {
        <p>Some attachments are locked. Check chat keys to view them.</p>
      }
      @if (failed()) {
        <p class="error" role="alert">Couldn't open the media or load more. Try again.</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" mat-dialog-close>Close</button>
    </mat-dialog-actions>
  `,
  styles: `
    .grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 3px;
      border-radius: 12px;
      overflow: hidden;
    }
    .thumb {
      position: relative;
      aspect-ratio: 1;
      padding: 0;
      border: none;
      background: var(--mat-sys-surface-container-highest);
      cursor: zoom-in;
    }
    img {
      display: block;
      inline-size: 100%;
      block-size: 100%;
      object-fit: cover;
    }
    .badge {
      position: absolute;
      inset: auto 4px 4px auto;
      color-scheme: dark;
      color: var(--mat-sys-on-surface);
      filter: drop-shadow(0 1px 2px var(--mat-sys-scrim));
    }
    .empty {
      display: flex;
      align-items: center;
      gap: 8px;
      color: var(--mat-sys-on-surface-variant);
    }
    .spinner {
      display: flex;
      justify-content: center;
      padding: 16px;
    }
    .more {
      display: block;
      margin: 8px auto 0;
    }
    .error {
      color: var(--mat-sys-error);
    }
  `,
})
export class ChannelMediaDialog {
  protected readonly data = inject<ChannelMediaData>(MAT_DIALOG_DATA);
  private readonly chat = inject(ChatData);
  private readonly secure = inject(SealedChatService);
  private readonly revision = this.secure.revision();
  private readonly auth = inject(AuthService);
  private readonly account = computed(() => this.auth.user()?.id ?? null);
  private readonly user = this.account();
  private readonly dialog = inject(MatDialog);
  private readonly ref = inject(MatDialogRef<ChannelMediaDialog>);
  private readonly destroy = inject(DestroyRef);

  protected readonly photos = signal<Media[]>([]);
  protected readonly urls = signal<Record<string, string>>({});
  protected readonly loading = signal(false);
  protected readonly opening = signal(false);
  protected readonly more = signal(true);
  protected readonly failed = signal(false);
  protected readonly locked = signal(false);

  private before: Pick<Message, 'id' | 'created_at'> | undefined;
  private generation = 0;
  private refreshVersion = 0;
  private pendingRows: Message[] = [];
  private readonly revalidations = new Set<Promise<void>>();
  private deadline?: ReturnType<typeof setTimeout>;
  private viewer?: {
    ref: NonNullable<ReturnType<typeof openPhotoViewer>>;
    media: Media;
    url?: string;
  };
  private readonly deleted = new Set<string>();

  constructor() {
    effect(() => {
      if (
        this.account() !== this.user ||
        this.secure.revision() !== this.revision ||
        this.data.accessible?.() === false
      )
        this.close();
    });
    effect(() => {
      if (this.data.recipient?.() === false) {
        this.refreshVersion++;
        for (const media of untracked(this.photos))
          if (media.sealed) this.deleted.add(media.messageId);
        for (const row of this.pendingRows) if (isSealed(row)) this.deleted.add(row.id);
        untracked(() => this.prune());
      }
    });
    this.chat
      .channelChanges(
        this.data.channelId,
        (connected) => {
          if (connected) this.refresh();
        },
        `chat-media:${crypto.randomUUID()}`,
      )
      .pipe(takeUntilDestroyed())
      .subscribe((row) => {
        if (!row.deleted_at && !row.view_once && !row.gift) return;
        this.deleted.add(row.id);
        this.prune();
      });
    const resume = () => {
      this.prune();
      if (document.visibilityState === 'visible') this.refresh();
    };
    document.addEventListener('visibilitychange', resume);
    effect((onCleanup) => {
      if (!this.data.clearsMessages && !this.data.membersOnly?.()) return;
      const heartbeat = setInterval(() => {
        if (document.visibilityState === 'visible' && !this.revalidations.size) this.refresh(true);
      }, 20_000);
      onCleanup(() => clearInterval(heartbeat));
    });
    this.destroy.onDestroy(() => {
      document.removeEventListener('visibilitychange', resume);
      this.clear();
    });
    void this.load();
  }

  private clear() {
    this.generation++;
    clearTimeout(this.deadline);
    this.pendingRows = [];
    this.revalidations.clear();
    this.closeViewer();
    this.photos.set([]);
    this.urls.set({});
  }

  private close() {
    this.clear();
    this.ref.close();
  }

  private closeViewer() {
    const viewer = this.viewer;
    this.viewer = undefined;
    if (viewer?.url) URL.revokeObjectURL(viewer.url);
    viewer?.ref.close();
  }

  private active(generation: number) {
    return (
      !this.destroy.destroyed &&
      generation === this.generation &&
      this.data.accessible?.() !== false &&
      this.user === this.account() &&
      this.revision === this.secure.revision()
    );
  }

  private visible(p: Pick<Media, 'messageId' | 'expires' | 'sealed'>, now = chatNow()) {
    return (
      this.data.accessible?.() !== false &&
      p.expires > now &&
      !this.deleted.has(p.messageId) &&
      (!p.sealed || this.data.recipient?.() !== false)
    );
  }

  private prune() {
    clearTimeout(this.deadline);
    const now = chatNow();
    const available = this.photos().filter((p) => this.visible(p, now));
    this.photos.set(available);
    const urls = this.urls();
    this.urls.set(
      Object.fromEntries(available.flatMap((p) => (urls[p.path] ? [[p.path, urls[p.path]]] : []))),
    );
    if (this.viewer && !this.visible(this.viewer.media, now)) this.closeViewer();
    const until = Math.min(...available.map((p) => p.expires)) - now;
    if (Number.isFinite(until) && until > 0)
      this.deadline = setTimeout(() => this.prune(), Math.min(until, 2_147_483_647));
  }

  private refresh(probeOldest = false) {
    if (!this.user || !this.active(this.generation)) return;
    this.refreshVersion++;
    const membershipOnly = probeOldest && !this.data.clearsMessages;
    const sealed = new Set([
      ...this.photos()
        .filter((p) => p.sealed)
        .map((p) => p.messageId),
      ...this.pendingRows.filter(isSealed).map((row) => row.id),
    ]);
    const ids = [
      ...new Set([
        ...this.photos().map((p) => p.messageId),
        ...this.pendingRows.map((row) => row.id),
      ]),
    ].filter((id) => !this.deleted.has(id) && (!membershipOnly || sealed.has(id)));
    if (!ids.length) return;
    const probes = new Set<string>();
    if (probeOldest && this.data.clearsMessages && ids.length > PAGE) probes.add(ids.at(-1)!);
    if (probeOldest && this.data.membersOnly?.() && (membershipOnly || probes.size)) {
      // Legacy rows may stay visible to an administrator after removal.
      const probe = ids.find((id) => sealed.has(id));
      if (probe) probes.add(probe);
    }
    const refresh = this.revalidate(this.user, ids, this.generation, [...probes]).finally(() => {
      this.revalidations.delete(refresh);
    });
    this.revalidations.add(refresh);
  }

  private async revalidate(user: string, ids: string[], generation: number, probes: string[]) {
    try {
      // Photos and pending rows are in newest-first order. A bulk clear
      // removes a prefix of older messages, so check the last photo first.
      if (probes.length && probes.length < ids.length) {
        const rows = await this.chat.messageLifetimes(this.data.channelId, user, probes);
        if (
          !this.active(generation) ||
          probes.every((id) =>
            rows.some(
              (row) => row.id === id && !row.deleted_at && this.expiration(row) > chatNow(),
            ),
          )
        )
          return;
      }
      const rows = await this.chat.messageLifetimes(this.data.channelId, user, ids);
      if (!this.active(generation)) return;
      const now = chatNow();
      const available = new Set(
        rows.filter((row) => !row.deleted_at && this.expiration(row) > now).map((row) => row.id),
      );
      for (const id of ids) if (!available.has(id)) this.deleted.add(id);
      this.prune();
    } catch {
      // A failed read cannot establish that a message was removed.
    }
  }

  protected async load(): Promise<void> {
    if (this.loading() || !this.user) return;
    const generation = this.generation;
    const refreshVersion = this.refreshVersion;
    this.loading.set(true);
    this.failed.set(false);
    try {
      const page = await this.chat.channelMediaMessages(this.data.channelId, PAGE, this.before);
      if (!this.active(generation)) return;
      this.pendingRows = page;
      // A refresh during the page request could not check that page's IDs.
      if (refreshVersion !== this.refreshVersion) this.refresh();
      const items = await Promise.all(page.map((row) => this.mediaOf(row, this.user!)));
      while (this.revalidations.size && this.active(generation))
        await Promise.all(this.revalidations);
      if (!this.active(generation)) return;
      this.pendingRows = [];
      this.more.set(page.length === PAGE);
      const last = page.at(-1);
      if (last) this.before = { id: last.id, created_at: last.created_at };
      if (items.some((item) => item === null)) this.locked.set(true);
      const added = items.flatMap((item) => item ?? []);
      this.photos.update((previous) => [...previous, ...added]);
      this.prune();

      // Legacy thumbnails use signed links. Encrypted files are only downloaded
      // and decrypted when a member opens one.
      const legacyPhotos = added.filter((p) => !p.sealed && !p.poster && this.visible(p));
      const urls = await Promise.all(legacyPhotos.map((p) => this.chat.photoUrl(p.path)));
      if (!this.active(generation)) return;
      this.urls.update((old) => {
        const next = { ...old };
        legacyPhotos.forEach((p, i) => {
          if (urls[i] && this.visible(p)) next[p.path] = urls[i];
        });
        return next;
      });
    } catch {
      if (this.active(generation)) this.failed.set(true);
    } finally {
      if (this.active(generation)) {
        this.pendingRows = [];
        this.loading.set(false);
      }
    }
  }

  private expiration(row: Pick<Message, 'created_at' | 'expires_at'>) {
    return messageDeadline(row, {
      kind: this.data.direct ? 'direct' : undefined,
      expires_at: this.data.expiresAt,
    });
  }

  private async mediaOf(row: Message, user: string): Promise<Media[] | null> {
    const expires = this.expiration(row);
    const context = { messageId: row.id, expires };
    if (row.view_once || row.gift || row.deleted_at || !this.visible(context)) return [];
    if (!isSealed(row)) {
      return photosOf(row)
        .filter((p) => p.kind !== 'audio')
        .map((p) => ({ ...context, path: p.path, video: p.kind === 'video', poster: p.poster }));
    }
    if (this.data.recipient?.() === false) return [];
    try {
      const content = await this.secure.open(user, row);
      return content.files
        .filter((file) => !file.mime.startsWith('audio/'))
        .map((file) => ({
          ...context,
          path: file.path,
          video: file.mime.startsWith('video/'),
          poster: file.poster,
          sealed: file,
        }));
    } catch {
      return null;
    }
  }

  protected async open(p: Media): Promise<void> {
    if (this.opening() || !this.visible(p) || !this.user) return;
    const generation = this.generation;
    this.opening.set(true);
    this.failed.set(false);
    let blobUrl: string | undefined;
    try {
      let url: string | null;
      if (p.sealed) {
        const blob = await this.secure.download(this.user, p.sealed);
        while (this.revalidations.size && this.active(generation))
          await Promise.all(this.revalidations);
        if (!this.active(generation) || !this.visible(p)) return;
        url = blobUrl = URL.createObjectURL(blob);
      } else {
        url = this.urls()[p.path] ?? (await this.chat.photoUrl(p.path));
      }
      if (!this.active(generation) || !this.visible(p)) return;
      if (!url) throw new Error('Attachment unavailable');
      this.closeViewer();
      const item: ViewerItem = p.video ? { video: url, poster: p.poster } : url;
      const ref = openPhotoViewer(this.dialog, [item], 0);
      if (!ref) return;
      this.viewer = { ref, url: blobUrl, media: p };
      blobUrl = undefined;
      ref.afterClosed().subscribe(() => {
        if (this.viewer?.ref !== ref) return;
        if (this.viewer.url) URL.revokeObjectURL(this.viewer.url);
        this.viewer = undefined;
      });
    } catch {
      if (this.active(generation)) this.failed.set(true);
    } finally {
      if (blobUrl) URL.revokeObjectURL(blobUrl);
      if (this.active(generation)) this.opening.set(false);
    }
  }
}
