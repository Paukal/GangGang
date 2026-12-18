import { Injectable, computed, effect, inject, signal } from '@angular/core';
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

  readonly profile = signal<Profile | null>(null);
  readonly membership = signal<Membership | null>(null);
  readonly club = computed(() => this.membership()?.clubs ?? null);
  readonly clubId = computed(() => this.membership()?.club_id ?? null);
  readonly isAdmin = computed(
    () => this.membership()?.role === 'admin' && this.membership()?.status === 'active',
  );
  readonly hasAccess = computed(() => {
    const status = this.membership()?.status;
    return status === 'active' || status === 'paused';
  });

  private loading: Promise<void> | null = null;
  private loadedFor: string | null = null;

  constructor() {
    // Drop cached data when the user signs out or switches account.
    effect(() => {
      const uid = this.auth.user()?.id ?? null;
      if (uid !== this.loadedFor) {
        this.loadedFor = null;
        this.loading = null;
        this.profile.set(null);
        this.membership.set(null);
      }
    });
  }

  /** Loads profile + membership once per signed-in user. */
  async ensureLoaded(): Promise<void> {
    // Route guards run concurrently: the session may still be loading from storage.
    await this.auth.ready;
    const uid = this.auth.user()?.id;
    if (!uid) return;
    if (this.loadedFor === uid && this.loading) return this.loading;
    this.loadedFor = uid;
    this.loading = this.load(uid).catch((e) => {
      this.loading = null;
      this.loadedFor = null;
      throw e;
    });
    return this.loading;
  }

  async reload(): Promise<void> {
    this.loading = null;
    this.loadedFor = null;
    await this.ensureLoaded();
  }

  private async load(uid: string): Promise<void> {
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
    if (profile.error) throw profile.error;
    if (membership.error) throw membership.error;
    this.profile.set(profile.data);
    this.membership.set(membership.data as Membership | null);
  }

  /** Re-reads the signed-in user's profile (e.g. after someone changed their nickname). */
  async reloadProfile(): Promise<void> {
    const uid = this.auth.user()?.id;
    if (!uid) return;
    const { data, error } = await this.supabase.from('profiles').select('*').eq('id', uid).single();
    if (error) throw error;
    this.profile.set(data);
  }

  async updateProfile(
    patch: Pick<
      TablesUpdate<'profiles'>,
      'first_name' | 'last_name' | 'birthday' | 'avatar_path' | 'theme'
    >,
  ): Promise<void> {
    const uid = this.auth.user()?.id;
    if (!uid) throw new Error('Not signed in');
    const { data, error } = await this.supabase
      .from('profiles')
      .update(patch)
      .eq('id', uid)
      .select('*')
      .single();
    if (error) throw error;
    this.profile.set(data);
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
