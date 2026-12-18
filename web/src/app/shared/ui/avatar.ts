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
    @if (src(); as url) {
      <img [src]="url" [alt]="name()" (error)="src.set(null)" />
    } @else {
      <span aria-hidden="true">{{ initials() }}</span>
    }
  `,
  host: {
    '[style.--size.px]': 'size()',
    '[attr.title]': 'name()',
    role: 'img',
    '[attr.aria-label]': 'name()',
  },
  styles: `
    :host {
      display: inline-grid;
      place-items: center;
      inline-size: var(--size);
      block-size: var(--size);
      border-radius: 50%;
      overflow: hidden;
      flex: none;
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
  `,
})
export class Avatar {
  private readonly urls = inject(AvatarUrlService);

  readonly path = input<string | null>(null);
  readonly name = input('');
  readonly size = input(40);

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
      this.src.set(null);
      if (path) {
        this.urls.url(path).then((url) => {
          if (this.path() === path) this.src.set(url);
        });
      }
    });
  }
}
