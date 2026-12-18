import {
  ChangeDetectionStrategy,
  Component,
  Injectable,
  computed,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { PresenceService } from '../../core/presence.service';
import { SUPABASE } from '../../core/supabase';

/** Signed URLs for the private avatars bucket, cached and de-duplicated. */
@Injectable({ providedIn: 'root' })
export class AvatarUrlService {
  private readonly supabase = inject(SUPABASE);
  private readonly cache = new Map<string, { url: Promise<string | null>; expires: number }>();
  private static readonly TTL_SECONDS = 60 * 60 * 12;

  url(path: string): Promise<string | null> {
    const hit = this.cache.get(path);
    if (hit && hit.expires > Date.now()) return hit.url;
    const url = this.supabase.storage
      .from('avatars')
      .createSignedUrl(path, AvatarUrlService.TTL_SECONDS)
      .then(({ data }) => data?.signedUrl ?? null);
    // Refresh well before the signed URL expires.
    this.cache.set(path, {
      url,
      expires: Date.now() + (AvatarUrlService.TTL_SECONDS - 600) * 1000,
    });
    return url;
  }
}

@Component({
  selector: 'app-avatar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="face">
      @if (src(); as url) {
        <img [src]="url" [alt]="name()" referrerpolicy="no-referrer" (error)="src.set(null)" />
      } @else {
        <span aria-hidden="true">{{ initials() }}</span>
      }
    </span>
    @if (presenceOf()) {
      <span class="dot" [class.on]="online()" aria-hidden="true"></span>
    }
  `,
  host: {
    '[style.--size.px]': 'size()',
    '[attr.title]': 'label()',
    role: 'img',
    '[attr.aria-label]': 'label()',
  },
  styles: `
    :host {
      position: relative;
      display: inline-block;
      inline-size: var(--size);
      block-size: var(--size);
      flex: none;
      /* Round, so rings drawn around it (box-shadow) stay round; the dot isn't clipped. */
      border-radius: 50%;
    }
    .face {
      display: grid;
      place-items: center;
      inline-size: 100%;
      block-size: 100%;
      border-radius: 50%;
      overflow: hidden;
      background: var(--mat-sys-primary-container);
      color: var(--mat-sys-on-primary-container);
      font: var(--mat-sys-label-large);
      font-size: calc(var(--size) * 0.4);
      user-select: none;
    }
    img {
      inline-size: 100%;
      block-size: 100%;
      object-fit: cover;
    }
    /* Online (green) / offline (grey) dot, ringed in the page colour. */
    .dot {
      position: absolute;
      inset-inline-end: -1px;
      inset-block-end: -1px;
      inline-size: max(8px, calc(var(--size) * 0.28));
      block-size: max(8px, calc(var(--size) * 0.28));
      box-sizing: border-box;
      border-radius: 50%;
      border: 2px solid var(--mat-sys-surface);
      background: var(--mat-sys-outline);
    }
    .dot.on {
      background: var(--app-online);
    }
  `,
})
export class Avatar {
  private readonly urls = inject(AvatarUrlService);

  /** Storage path in the avatars bucket (uploaded photo), or a full https URL. */
  readonly path = input<string | null>(null);
  /** External photo (e.g. Google account picture), used when there is no uploaded photo. */
  readonly url = input<string | null>(null);
  readonly name = input('');
  readonly size = input(40);
  /** Member id: shows a green (online) or grey (offline) dot. */
  readonly presenceOf = input<string | null>(null);

  private readonly presence = inject(PresenceService);
  protected readonly online = computed(() => this.presence.isOnline(this.presenceOf()));
  protected readonly label = computed(() =>
    this.presenceOf() ? `${this.name()}${this.online() ? ' (online)' : ''}` : this.name(),
  );

  protected readonly src = signal<string | null>(null);
  protected readonly initials = computed(
    () =>
      this.name()
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((w) => w[0]!.toUpperCase())
        .join('') || '?',
  );

  constructor() {
    effect(() => {
      const path = this.path();
      const external = this.url();
      if (path?.startsWith('https://')) {
        this.src.set(path);
      } else if (path) {
        this.src.set(null);
        this.urls.url(path).then((signed) => {
          if (this.path() === path) this.src.set(signed ?? external);
        });
      } else {
        this.src.set(external?.startsWith('https://') ? external : null);
      }
    });
  }
}
