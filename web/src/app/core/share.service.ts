import { Injectable } from '@angular/core';

/** Something shared into GangGang from another app (Android "Share" → GangGang). */
export interface Shared {
  text: string;
  files: File[];
}

/** Where the service worker (public/sw.js) leaves what was shared. */
const CACHE = 'gg-share';

/**
 * Shared photos, videos and text: the service worker stores them, the Share page reads
 * them and lets you pick a chat, and that chat takes them into its message box.
 */
@Injectable({ providedIn: 'root' })
export class ShareService {
  private pending: Shared | null = null;

  /** Reads (and clears) what the service worker stored. */
  async readIncoming(): Promise<Shared | null> {
    if (!('caches' in window)) return null;
    try {
      const cache = await caches.open(CACHE);
      const meta = await cache.match('/__share/meta');
      if (!meta) return null;
      const info = (await meta.json()) as {
        title?: string;
        text?: string;
        url?: string;
        files?: { key: string; name: string; type: string }[];
      };
      const files: File[] = [];
      for (const f of info.files ?? []) {
        const res = await cache.match(f.key);
        if (res) files.push(new File([await res.blob()], f.name, { type: f.type }));
      }
      await caches.delete(CACHE);
      // Apps share a link as text, url or both: keep each part once, skip ones repeated inside others.
      const raw = [info.title, info.text, info.url].map((p) => (p ?? '').trim()).filter(Boolean);
      const text = raw
        .filter((p, i) => raw.indexOf(p) === i && !raw.some((q) => q !== p && q.includes(p)))
        .join('\n');
      return text || files.length ? { text, files } : null;
    } catch (e) {
      console.warn('Could not read the shared items', e);
      return null;
    }
  }

  /** Hand it to the chat that opens next. */
  give(shared: Shared): void {
    this.pending = shared;
  }

  take(): Shared | null {
    const s = this.pending;
    this.pending = null;
    return s;
  }
}
