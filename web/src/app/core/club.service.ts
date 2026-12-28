import { Injectable, computed, inject, signal } from '@angular/core';
import { AuthService } from './auth.service';
import { SUPABASE } from './supabase';
import type { Tables, TablesUpdate } from '../data/database.types';

export type Profile = Tables<'profiles'>;
export type Club = Tables<'clubs'>;
export type Membership = Tables<'club_members'> & { clubs: Club };

/**
 * The signed-in user's profile and club membership. The MVP has exactly one
 * club per user; `club_id` is still carried everywhere for future multi-club.
 */
@Injectable({ providedIn: 'root' })
export class ClubService {
  private readonly supabase = inject(SUPABASE);
  private readonly auth = inject(AuthService);

  private readonly profileState = signal<{ generation: number; value: Profile | null } | null>(
    null,
  );
  private readonly memberState = signal<{ generation: number; value: Membership | null } | null>(
    null,
  );
  readonly profile = computed(() => {
    const state = this.profileState();
    return state?.generation === this.auth.generation() ? state.value : null;
  });
  readonly membership = computed(() => {
    const state = this.memberState();
    return state?.generation === this.auth.generation() ? state.value : null;
  });
  readonly club = computed(() => this.membership()?.clubs ?? null);
  readonly clubId = computed(() => this.membership()?.club_id ?? null);
  readonly isAdmin = computed(
    () => this.membership()?.role === 'admin' && this.membership()?.status === 'active',
  );
  readonly hasAccess = computed(() => {
    const status = this.membership()?.status;
    return status === 'active' || status === 'paused';
  });

  private loading: { generation: number; request: Promise<void> } | null = null;

  /** Loads profile + membership once per signed-in user. */
  async ensureLoaded(): Promise<void> {
    // Route guards run concurrently: the session may still be loading from storage.
    await this.auth.ready;
    const uid = this.auth.user()?.id;
    if (!uid) return;
    const generation = this.auth.generation();
    if (this.loading?.generation === generation) return this.loading.request;
    const current = () =>
      generation === this.auth.generation() && this.loading?.request === request;
    const request = this.load(uid, generation, current).catch((error) => {
      if (current()) {
        this.loading = null;
        throw error;
      }
    });
    this.loading = { generation, request };
    return request;
  }

  async reload(): Promise<void> {
    this.loading = null;
    await this.ensureLoaded();
  }

  private async load(uid: string, generation: number, current: () => boolean): Promise<void> {
    const [profile, membership] = await Promise.all([
      this.supabase.from('profiles').select('*').eq('id', uid).single(),
      this.supabase
        .from('club_members')
        .select('*, clubs(*)')
        .eq('user_id', uid)
        .order('created_at')
        .limit(1)
        .maybeSingle(),
    ]);
    if (!current()) return;
    if (profile.error) throw profile.error;
    if (membership.error) throw membership.error;
    this.profileState.set({ generation, value: profile.data });
    this.memberState.set({ generation, value: membership.data as Membership | null });
  }

  /** Re-reads the signed-in user's profile (e.g. after someone changed their nickname). */
  async reloadProfile(): Promise<void> {
    const generation = this.auth.generation();
    const uid = this.auth.user()?.id;
    if (!uid) return;
    const { data, error } = await this.supabase.from('profiles').select('*').eq('id', uid).single();
    if (generation !== this.auth.generation()) return;
    if (error) throw error;
    this.profileState.set({ generation, value: data });
  }

  async updateProfile(
    patch: Pick<
      TablesUpdate<'profiles'>,
      'first_name' | 'last_name' | 'birthday' | 'avatar_path' | 'theme'
    >,
  ): Promise<void> {
    const generation = this.auth.generation();
    const uid = this.auth.user()?.id;
    if (!uid) throw new Error('Not signed in');
    const { data, error } = await this.supabase
      .from('profiles')
      .update(patch)
      .eq('id', uid)
      .select('*')
      .single();
    if (generation !== this.auth.generation()) return;
    if (error) throw error;
    this.profileState.set({ generation, value: data });
  }
}

/** The bits of a profile needed to name someone. */
export type NameBits = Pick<Profile, 'first_name' | 'last_name' | 'email'> & {
  nickname?: string | null;
};

/** Nickname if set, otherwise "First Last", otherwise the email. Use wherever a name is shown. */
export function displayName(p: NameBits | null | undefined): string {
  if (!p) return '';
  const nick = p.nickname?.trim();
  if (nick) return nick;
  const name = `${p.first_name} ${p.last_name}`.trim();
  return name || p.email;
}

/** Nickname if set, otherwise the first name: for tight spots (tables, chat previews). */
export function shortName(p: NameBits | null | undefined): string {
  if (!p) return '';
  return p.nickname?.trim() || p.first_name.trim() || displayName(p);
}

/** "First Last" (ignores the nickname), for showing someone's real name next to it. */
export function realName(p: NameBits | null | undefined): string {
  if (!p) return '';
  return `${p.first_name} ${p.last_name}`.trim() || p.email;
}
