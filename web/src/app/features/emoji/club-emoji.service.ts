import { Injectable, computed, inject, signal } from '@angular/core';
import { SUPABASE } from '../../core/supabase';
import type { Tables } from '../../data/database.types';

export type ClubEmoji = Tables<'club_emoji'> & { url: string | null };

export const MAX_CLUB_EMOJI = 50;
/** `:name:` as typed in messages and stored as a reaction. */
export const EMOJI_CODE = /:([a-z0-9_]{2,32}):/g;
const SIZE = 128;
const MAX_GIF_BYTES = 1024 * 1024;
const URL_SECONDS = 6 * 3600;

export function isClubEmojiCode(s: string | null | undefined): boolean {
  return !!s && /^:[a-z0-9_]{2,32}:$/.test(s);
}

/** Static images → 128 px WebP (fits inside the square, keeps transparency). */
async function shrink(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, SIZE / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/webp', 0.9));
  if (blob && blob.type === 'image/webp') return blob;
  // Safari can't encode WebP: PNG instead.
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Could not read the image.'))),
      'image/png',
    ),
  );
}

/** A name suggestion from the file name: "Party Parrot.gif" → "party_parrot". */
export function suggestName(fileName: string): string {
  return (
    fileName
      .replace(/\.[^.]+$/, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 32) || 'emoji'
  );
}

/** The club's own emoji: list, image links, add and remove. */
@Injectable({ providedIn: 'root' })
export class ClubEmojiService {
  private readonly supabase = inject(SUPABASE);

  readonly list = signal<ClubEmoji[]>([]);
  /** name → image link */
  readonly byName = computed(() => new Map(this.list().map((e) => [e.name, e.url])));

  private loadedFor: string | null = null;
  private loadedAt = 0;
  private loading: Promise<void> | null = null;
  private watching: string | null = null;
  private reloadTimer: ReturnType<typeof setTimeout> | null = null;

  /** Loads (or refreshes after a while) the club's emoji, and keeps them live. */
  load(clubId: string, force = false): Promise<void> {
    this.watch(clubId);
    const fresh =
      this.loadedFor === clubId && Date.now() - this.loadedAt < (URL_SECONDS - 600) * 1000;
    if (!force && fresh) return Promise.resolve();
    if (this.loading && !force) return this.loading;
    this.loading = this.fetch(clubId).finally(() => (this.loading = null));
    return this.loading;
  }

  /** Someone added or removed an emoji: reload for everyone, without reopening the app. */
  private watch(clubId: string): void {
    if (this.watching === clubId) return;
    this.watching = clubId;
    this.supabase
      .channel(`club-emoji:${clubId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'club_emoji', filter: `club_id=eq.${clubId}` },
        () => {
          if (this.reloadTimer) clearTimeout(this.reloadTimer);
          this.reloadTimer = setTimeout(
            () => void this.load(clubId, true).catch(() => undefined),
            300,
          );
        },
      )
      .subscribe();
  }

  urlOf(code: string): string | null {
    return this.byName().get(code.replace(/^:|:$/g, '')) ?? null;
  }

  /** Splits text into plain parts and known club emoji. */
  parts(text: string): { text: string; url: string | null }[] {
    const names = this.byName();
    if (!names.size || !text.includes(':')) return [{ text, url: null }];
    const out: { text: string; url: string | null }[] = [];
    let last = 0;
    for (const m of text.matchAll(EMOJI_CODE)) {
      const url = names.get(m[1]);
      if (!url) continue;
      if (m.index > last) out.push({ text: text.slice(last, m.index), url: null });
      out.push({ text: m[0], url });
      last = m.index + m[0].length;
    }
    if (last < text.length) out.push({ text: text.slice(last), url: null });
    return out.length ? out : [{ text, url: null }];
  }

  /** `prepared`: an already cropped photo (then `file` is only checked for its type). */
  async add(clubId: string, file: File, name: string, prepared?: Blob): Promise<ClubEmoji> {
    const gif = file.type === 'image/gif';
    if (gif && file.size > MAX_GIF_BYTES) {
      throw new Error('That GIF is too big. Use one under 1 MB.');
    }
    if (!gif && !file.type.startsWith('image/')) throw new Error('Pick an image or a GIF.');
    // GIFs are kept as they are so they stay animated.
    const blob = gif ? file : (prepared ?? (await shrink(file)));
    const ext = gif ? 'gif' : blob.type === 'image/webp' ? 'webp' : 'png';
    const path = `${clubId}/${crypto.randomUUID()}.${ext}`;
    const up = await this.supabase.storage
      .from('club-emoji')
      .upload(path, blob, { contentType: blob.type || `image/${ext}`, cacheControl: '31536000' });
    if (up.error) throw up.error;
    const { data, error } = await this.supabase.rpc('add_club_emoji', {
      p_club_id: clubId,
      p_name: name,
      p_path: path,
      p_animated: gif,
    });
    if (error) {
      await this.supabase.storage.from('club-emoji').remove([path]);
      throw error;
    }
    await this.load(clubId, true);
    return { ...(data as Tables<'club_emoji'>), url: this.byName().get(name) ?? null };
  }

  async remove(clubId: string, id: string): Promise<void> {
    const { error } = await this.supabase.rpc('delete_club_emoji', { p_id: id });
    if (error) throw error;
    await this.load(clubId, true);
  }

  private async fetch(clubId: string): Promise<void> {
    const { data, error } = await this.supabase
      .from('club_emoji')
      .select('*')
      .eq('club_id', clubId)
      .order('name');
    if (error) throw error;
    const rows = data ?? [];
    let urls = new Map<string, string>();
    if (rows.length) {
      const signed = await this.supabase.storage.from('club-emoji').createSignedUrls(
        rows.map((r) => r.path),
        URL_SECONDS,
      );
      if (signed.error) throw signed.error;
      urls = new Map(
        (signed.data ?? []).flatMap((s) =>
          s.path && s.signedUrl ? [[s.path, s.signedUrl] as const] : [],
        ),
      );
    }
    this.list.set(rows.map((r) => ({ ...r, url: urls.get(r.path) ?? null })));
    this.loadedFor = clubId;
    this.loadedAt = Date.now();
  }
}
