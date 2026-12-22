import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { AuthService } from '../../core/auth.service';
import { ClubService } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { SUPABASE } from '../../core/supabase';
import { confirmAction } from '../../shared/ui/confirm-dialog';
import { openPhotoViewer } from '../../shared/ui/photo-viewer';
import { shrinkPhoto } from '../chat/shrink-image';
import { formatClubInstant } from '../../shared/time/club-time';

const BUCKET = 'event-photos';
const MAX_AT_ONCE = 20;

interface Photo {
  id: string;
  user_id: string;
  path: string;
  url: string | null;
}

/** An event's photo album: anyone in the club adds photos (gallery or camera) once it started. */
@Component({
  selector: 'app-event-photos',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatCardModule, MatButtonModule, MatIconModule],
  template: `
    <mat-card appearance="outlined">
      <mat-card-header>
        <mat-card-title>Photos</mat-card-title>
        <mat-card-subtitle>
          {{ photos().length ? photos().length + ' from the club' : 'Share how it went' }}
        </mat-card-subtitle>
      </mat-card-header>
      @if (pointsHint(); as hint) {
        <p class="points-hint">
          <mat-icon aria-hidden="true">stars</mat-icon>
          {{ hint }}
        </p>
      }
      <mat-card-content>
        @if (photos().length) {
          <div class="grid">
            @for (p of photos(); track p.id; let i = $index) {
              <span class="cell">
                <button
                  type="button"
                  class="thumb"
                  [attr.aria-label]="'Photo ' + (i + 1)"
                  (click)="open(i)"
                >
                  @if (p.url) {
                    <img [src]="p.url" alt="" loading="lazy" />
                  }
                </button>
                @if (p.user_id === myId() || club.isAdmin()) {
                  <button
                    type="button"
                    class="remove"
                    aria-label="Remove photo"
                    (click)="remove(p)"
                  >
                    <mat-icon>close</mat-icon>
                  </button>
                }
              </span>
            }
          </div>
        }
        @if (uploading(); as n) {
          <p class="muted">Uploading {{ n }} {{ n === 1 ? 'photo' : 'photos' }}…</p>
        }
      </mat-card-content>
      <mat-card-actions class="acts">
        <button
          mat-stroked-button
          type="button"
          [disabled]="!!uploading()"
          (click)="gallery.click()"
        >
          <mat-icon>photo_library</mat-icon>
          Gallery
        </button>
        <button
          mat-stroked-button
          type="button"
          [disabled]="!!uploading()"
          (click)="camera.click()"
        >
          <mat-icon>photo_camera</mat-icon>
          Camera
        </button>
      </mat-card-actions>
      <input #gallery hidden type="file" accept="image/*" multiple (change)="picked(gallery)" />
      <input
        #camera
        hidden
        type="file"
        accept="image/*"
        capture="environment"
        (change)="picked(camera)"
      />
    </mat-card>
  `,
  styles: `
    .points-hint {
      display: flex;
      align-items: center;
      gap: 6px;
      margin: 0 16px 8px;
      color: var(--mat-sys-primary);
      font: var(--mat-sys-label-large);
    }
    .points-hint mat-icon {
      font-size: 18px;
      inline-size: 18px;
      block-size: 18px;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 4px;
    }
    .cell {
      position: relative;
    }
    .thumb {
      display: block;
      inline-size: 100%;
      aspect-ratio: 1;
      padding: 0;
      border: 0;
      border-radius: 8px;
      overflow: hidden;
      background: var(--mat-sys-surface-container-high);
      cursor: pointer;
    }
    .thumb img {
      inline-size: 100%;
      block-size: 100%;
      object-fit: cover;
      display: block;
    }
    .remove {
      position: absolute;
      inset-block-start: 4px;
      inset-inline-end: 4px;
      display: grid;
      place-items: center;
      inline-size: 26px;
      block-size: 26px;
      padding: 0;
      border: 0;
      border-radius: 50%;
      background: color-mix(in srgb, var(--mat-sys-surface) 80%, transparent);
      color: var(--mat-sys-on-surface);
      cursor: pointer;
      mat-icon {
        font-size: 18px;
        inline-size: 18px;
        block-size: 18px;
      }
    }
    .acts {
      gap: 8px;
    }
    .muted {
      color: var(--mat-sys-on-surface-variant);
    }
  `,
})
export class EventPhotos {
  readonly eventId = input.required<string>();
  /** Until when my first photo earns +5 (null: no points to get). */
  readonly pointsUntil = input<string | null>(null);
  protected readonly pointsHint = computed(() => {
    const until = this.pointsUntil();
    const me = this.myId();
    if (!until || this.photos().some((p) => p.user_id === me)) return null;
    return `+5 points if you add a photo by ${formatClubInstant(until, { weekday: 'short', hour: '2-digit', minute: '2-digit' })}`;
  });

  private readonly supabase = inject(SUPABASE);
  private readonly auth = inject(AuthService);
  protected readonly club = inject(ClubService);
  private readonly notify = inject(NotifyService);
  private readonly dialog = inject(MatDialog);

  protected readonly myId = computed(() => this.auth.user()?.id ?? null);
  protected readonly photos = signal<Photo[]>([]);
  protected readonly uploading = signal(0);

  constructor() {
    effect(() => {
      const id = this.eventId();
      untracked(() => void this.load(id));
    });
  }

  private async load(eventId: string): Promise<void> {
    const { data, error } = await this.supabase
      .from('event_photos')
      .select('id, user_id, path')
      .eq('event_id', eventId)
      .order('created_at');
    if (error || eventId !== this.eventId()) return;
    const rows = data ?? [];
    const urls = new Map<string, string>();
    if (rows.length) {
      const { data: signed } = await this.supabase.storage.from(BUCKET).createSignedUrls(
        rows.map((r) => r.path),
        3600,
      );
      for (const s of signed ?? []) if (s.path && s.signedUrl) urls.set(s.path, s.signedUrl);
    }
    this.photos.set(rows.map((r) => ({ ...r, url: urls.get(r.path) ?? null })));
  }

  protected open(index: number): void {
    const list = this.photos().filter((p) => p.url);
    const at = list.indexOf(this.photos()[index]);
    openPhotoViewer(
      this.dialog,
      list.map((p) => p.url!),
      Math.max(0, at),
    );
  }

  protected async picked(input: HTMLInputElement): Promise<void> {
    const files = [...(input.files ?? [])].slice(0, MAX_AT_ONCE);
    input.value = '';
    const clubId = this.club.clubId();
    const me = this.myId();
    if (!files.length || !clubId || !me) return;
    const eventId = this.eventId();
    this.uploading.set(files.length);
    let failed = 0;
    for (const file of files) {
      try {
        const photo = await shrinkPhoto(file, 1600);
        const path = `${clubId}/${eventId}/${me}/${crypto.randomUUID()}.${photo.ext}`;
        const up = await this.supabase.storage
          .from(BUCKET)
          .upload(path, photo.blob, { contentType: photo.blob.type });
        if (up.error) throw up.error;
        const { error } = await this.supabase.from('event_photos').insert({
          club_id: clubId,
          event_id: eventId,
          user_id: me,
          path,
          w: photo.width,
          h: photo.height,
        });
        if (error) {
          await this.supabase.storage.from(BUCKET).remove([path]);
          throw error;
        }
      } catch (e) {
        console.error(e);
        failed++;
      }
      this.uploading.update((n) => n - 1);
    }
    if (failed) this.notify.error(null, `${failed} photo(s) could not be added.`);
    else this.notify.success(files.length === 1 ? 'Photo added' : `${files.length} photos added`);
    await this.load(eventId);
  }

  protected async remove(p: Photo): Promise<void> {
    const ok = await confirmAction(this.dialog, {
      title: 'Remove this photo?',
      message: 'It will be gone for everyone.',
      confirmLabel: 'Remove',
    });
    if (!ok) return;
    const { error } = await this.supabase.from('event_photos').delete().eq('id', p.id);
    if (error) {
      this.notify.error(error, 'Could not remove the photo.');
      return;
    }
    // The file goes too (yours, or anyone's when you're an admin).
    await this.supabase.storage.from(BUCKET).remove([p.path]);
    this.photos.update((list) => list.filter((x) => x.id !== p.id));
  }
}
