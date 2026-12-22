import { Injectable, computed, inject, signal } from '@angular/core';
import type { AuthChangeEvent, Session } from '@supabase/supabase-js';
import { closeOtherPreviews, rememberPreviewSession } from './preview-settings';
import { SUPABASE } from './supabase';

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly supabase = inject(SUPABASE);

  readonly session = signal<Session | null>(null);
  readonly lastEvent = signal<AuthChangeEvent | null>(null);
  readonly user = computed(() => this.session()?.user ?? null);
  readonly isAuthenticated = computed(() => this.session() !== null);

  /** Resolves once the stored session (or one returned from Google) is known. */
  readonly ready: Promise<void>;

  constructor() {
    this.supabase.auth.onAuthStateChange((event, session) => {
      this.lastEvent.set(event);
      this.session.set(session);
      // The service worker needs an account and deadline even on public routes.
      // No bearer or refresh token is copied into its storage.
      const user = session?.user.id;
      const expires = (session?.expires_at ?? 0) * 1000;
      void rememberPreviewSession(user && expires ? { user, expires } : null).catch(() => {});
      void closeOtherPreviews(user);
    });
    this.ready = this.supabase.auth.getSession().then(({ data }) => {
      this.session.set(data.session);
    });
  }

  /** Redirects to Google; comes back to `returnPath` (same origin) signed in. */
  async signInWithGoogle(returnPath = '/'): Promise<void> {
    const safePath = returnPath.startsWith('/') && !returnPath.startsWith('//') ? returnPath : '/';
    const { error } = await this.supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: `${location.origin}${safePath}`,
        queryParams: { prompt: 'select_account' },
      },
    });
    if (error) throw error;
  }

  /** Local development only: demo accounts from supabase/seed.sql. */
  async signInWithPassword(email: string, password: string): Promise<void> {
    const { error } = await this.supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    if (error) throw error;
  }

  async chatSessionId(): Promise<string | null> {
    const token = this.session()?.access_token;
    if (!token) return null;
    try {
      const { decodeJwt } = await import('jose');
      const { session_id: id } = decodeJwt(token);
      return typeof id === 'string' ? id : null;
    } catch {
      return null;
    }
  }

  async signOut(scope: 'global' | 'local' = 'global'): Promise<void> {
    // An account switch can immediately navigate away after sign-out.
    const [, , { error }] = await Promise.all([
      rememberPreviewSession(null).catch(() => {}),
      closeOtherPreviews(),
      this.supabase.auth.signOut({ scope }),
    ]);
    // The local SDK path removes the browser session before revoking it remotely.
    if (error && (scope !== 'local' || this.session())) throw error;
  }
}
