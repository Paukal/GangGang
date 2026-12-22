import { Injectable, computed, effect, inject, signal } from '@angular/core';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { AuthService } from '../../core/auth.service';
import { ClubService } from '../../core/club.service';
import { SUPABASE } from '../../core/supabase';
import { CLUB_TIME_ZONE } from '../../shared/time/club-time';
import type { Json, Tables } from '../../data/database.types';
import { ChatData } from '../chat/chat.data';
import type { ShrunkPhoto } from '../chat/shrink-image';

export type OutMode = 'out' | 'free';
export type OutAnswer = 'coming' | 'cant';
export type OutStatus = Tables<'out_statuses'> & {
  responses: { user_id: string; answer: OutAnswer }[];
};

/** How long a status lasts: minutes, or 0 = tonight (until 04:00). */
export const OUT_DURATIONS = [
  { minutes: 60, label: '1 h' },
  { minutes: 120, label: '2 h' },
  { minutes: 240, label: '4 h' },
  { minutes: 0, label: 'Tonight' },
] as const;

export const OUT_ICON: Record<OutMode, string> = { out: '🍻', free: '🙋' };

/**
 * "I'm out" / "I'm free": the club's active statuses, kept live. Used by Home, the story
 * viewer and the ring around profile pictures.
 */
@Injectable({ providedIn: 'root' })
export class OutService {
  private readonly supabase = inject(SUPABASE);
  private readonly auth = inject(AuthService);
  private readonly club = inject(ClubService);
  private readonly chat = inject(ChatData);

  private readonly all = signal<OutStatus[]>([]);
  /** Ticks every 30 s so statuses disappear when their time is up. */
  private readonly now = signal(Date.now());
  private channel: RealtimeChannel | null = null;
  private reloadTimer?: ReturnType<typeof setTimeout>;

  /** Active statuses, newest first. */
  readonly active = computed(() => {
    const now = this.now();
    return this.all().filter((s) => !s.ended_at && Date.parse(s.until) > now);
  });
  /** user id → their active status */
  readonly byUser = computed(() => new Map(this.active().map((s) => [s.user_id, s])));

  constructor() {
    setInterval(() => this.now.set(Date.now()), 30_000);
    effect((onCleanup) => {
      const clubId = this.club.clubId();
      const generation = this.auth.generation();
      this.all.set([]);
      if (!clubId) return;
      void this.load(clubId);
      const reload = () => {
        if (generation === this.auth.generation()) this.reloadSoon(clubId);
      };
      let connected = 0;
      this.channel = this.supabase
        .channel(`out:${clubId}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'out_statuses', filter: `club_id=eq.${clubId}` },
          reload,
        )
        .on('postgres_changes', { event: '*', schema: 'public', table: 'out_responses' }, reload)
        // (Re)connected, e.g. after the phone slept: changes made meanwhile weren't sent.
        .subscribe((status) => {
          if (status === 'SUBSCRIBED' && connected++) reload();
        });
      // Back in the app or back online: catch up on stories posted while away.
      const onVisible = () => {
        if (document.visibilityState === 'visible') reload();
      };
      const onOnline = reload;
      document.addEventListener('visibilitychange', onVisible);
      window.addEventListener('online', onOnline);
      onCleanup(() => {
        clearTimeout(this.reloadTimer);
        document.removeEventListener('visibilitychange', onVisible);
        window.removeEventListener('online', onOnline);
        if (this.channel) void this.supabase.removeChannel(this.channel);
        this.channel = null;
      });
    });
  }

  private reloadSoon(clubId: string): void {
    clearTimeout(this.reloadTimer);
    this.reloadTimer = setTimeout(() => void this.load(clubId), 250);
  }

  async load(clubId = this.club.clubId()): Promise<void> {
    if (!clubId || clubId !== this.club.clubId()) return;
    const generation = this.auth.generation();
    const { data, error } = await this.supabase
      .from('out_statuses')
      .select('*, responses:out_responses(user_id, answer)')
      .eq('club_id', clubId)
      .is('ended_at', null)
      .gt('until', new Date().toISOString())
      .order('created_at', { ascending: false });
    if (generation !== this.auth.generation() || clubId !== this.club.clubId()) return;
    if (error) {
      console.warn('Could not load statuses', error);
      return;
    }
    this.now.set(Date.now());
    this.all.set(data as OutStatus[]);
  }

  /** A status by id, active or not (from what's loaded, else the database). */
  async find(id: string): Promise<OutStatus | null> {
    const generation = this.auth.generation();
    const hit = this.active().find((s) => s.id === id);
    if (hit) return hit;
    const { data } = await this.supabase
      .from('out_statuses')
      .select('*, responses:out_responses(user_id, answer)')
      .eq('id', id)
      .maybeSingle();
    if (generation !== this.auth.generation()) return null;
    return (data as OutStatus | null) ?? null;
  }

  async statusPhoto(path: string): Promise<Blob | null> {
    const generation = this.auth.generation();
    const { data } = await this.supabase.storage.from('out-photos').download(path);
    return generation === this.auth.generation() ? data : null;
  }

  async start(
    clubId: string,
    poster: string,
    mode: OutMode,
    note: string,
    minutes: number,
    photo: ShrunkPhoto | null,
    tipsy: number | null = null,
    hype: number | null = null,
  ): Promise<OutStatus> {
    const generation = this.auth.generation();
    let attachment: Json | undefined;
    if (photo) {
      // Storage policies require the same poster and club as the status RPC.
      const path = [clubId, poster, crypto.randomUUID() + '.' + photo.ext].join('/');
      const { error } = await this.supabase.storage.from('out-photos').upload(path, photo.blob, {
        contentType: photo.blob.type,
        upsert: false,
      });
      if (error) throw error;
      attachment = { path, w: photo.width, h: photo.height };
    }
    const token = await this.chat.senderAuthorization(poster);
    const { data, error } = await this.supabase
      .rpc('start_out', {
        p_club_id: clubId,
        p_mode: mode,
        p_note: note,
        p_minutes: minutes,
        p_photo: attachment,
        p_tipsy: tipsy ?? undefined,
        p_hype: hype ?? undefined,
        p_mirror: false,
      })
      .setHeader('Authorization', token);
    if (error) throw error;
    if (generation === this.auth.generation()) await this.load(clubId);
    return { ...(data as Tables<'out_statuses'>), responses: [] };
  }

  /** Change my drunk-o-meter (0–100). Updates the screen straight away. */
  async setTipsy(id: string, tipsy: number): Promise<void> {
    const generation = this.auth.generation();
    const before = this.all();
    this.all.update((list) => list.map((s) => (s.id === id ? { ...s, tipsy } : s)));
    const { error } = await this.supabase.rpc('set_out_tipsy', {
      p_status_id: id,
      p_tipsy: tipsy,
    });
    if (error) {
      if (generation === this.auth.generation()) this.all.set(before);
      throw error;
    }
  }

  /** Change my hype meter (0–100). Updates the screen straight away. */
  async setHype(id: string, hype: number): Promise<void> {
    const generation = this.auth.generation();
    const before = this.all();
    this.all.update((list) => list.map((s) => (s.id === id ? { ...s, hype } : s)));
    const { error } = await this.supabase.rpc('set_out_hype', { p_status_id: id, p_hype: hype });
    if (error) {
      if (generation === this.auth.generation()) this.all.set(before);
      throw error;
    }
  }

  async end(id: string): Promise<void> {
    const generation = this.auth.generation();
    const { error } = await this.supabase.rpc('end_out', { p_status_id: id });
    if (error) throw error;
    if (generation === this.auth.generation())
      this.all.update((list) => list.filter((s) => s.id !== id));
  }

  /** Undo right after ending it (the database allows this for a few minutes). */
  async reopen(id: string): Promise<void> {
    const generation = this.auth.generation();
    const { error } = await this.supabase.rpc('reopen_out', { p_status_id: id });
    if (error) throw error;
    if (generation === this.auth.generation()) await this.load();
  }

  /** My answer; null takes it back. Updates the screen straight away. */
  async respond(id: string, me: string, answer: OutAnswer | null): Promise<void> {
    const generation = this.auth.generation();
    const before = this.all();
    this.all.update((list) =>
      list.map((s) =>
        s.id !== id
          ? s
          : {
              ...s,
              responses: [
                ...s.responses.filter((r) => r.user_id !== me),
                ...(answer ? [{ user_id: me, answer }] : []),
              ],
            },
      ),
    );
    const { error } = await this.supabase.rpc('respond_out', {
      p_status_id: id,
      // null takes the answer back (the function has no default, so send it explicitly).
      p_answer: answer as string,
    });
    if (error) {
      if (generation === this.auth.generation()) this.all.set(before);
      throw error;
    }
  }
}

/** "until 23:00" or "tonight". */
export function outUntilLabel(s: Pick<OutStatus, 'until'>): string {
  const t = new Intl.DateTimeFormat('en-GB', {
    timeZone: CLUB_TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(s.until));
  return t === '04:00' ? 'tonight' : `until ${t}`;
}
