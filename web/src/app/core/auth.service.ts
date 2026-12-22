import { Injectable, computed, inject, signal } from '@angular/core';
import { decodeJwt } from 'jose';
import type { AuthChangeEvent, Session } from '@supabase/supabase-js';
import {
  closeOtherNotifications,
  rememberPreviewSession,
  retirePushSession,
} from './preview-settings';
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
      const before = this.session();
      const previous = this.sessionId(before);
      const id = this.sessionId(session);
      this.lastEvent.set(event);
      this.session.set(session);
      const user = session?.user.id;
      const expires = (session?.expires_at ?? 0) * 1000;
      const ended = event === 'SIGNED_OUT' || (previous && id && previous !== id);
      if (user && id) {
        const endedId = ended ? (previous ?? undefined) : undefined;
        void rememberPreviewSession({ user, expires, id }, endedId).catch(() => {
          if (endedId) void retirePushSession(endedId);
        });
      } else {
        void retirePushSession(previous ?? undefined);
      }
      if (previous !== id || !id) void closeOtherNotifications(id ?? undefined);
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

  private sessionId(session: Session | null): string | null {
    if (!session?.access_token) return null;
    try {
      const { session_id: id } = decodeJwt(session.access_token);
      return typeof id === 'string' ? id : null;
    } catch {
      return null;
    }
  }

  async chatSessionId(): Promise<string | null> {
    return this.sessionId(this.session());
  }

  async stopPushForCurrentSession(): Promise<boolean> {
    const sessionId = this.sessionId(this.session());
    const cleared = await retirePushSession(sessionId ?? undefined);
    await closeOtherNotifications();
    return cleared;
  }

  async signOut(scope: 'global' | 'local' = 'global'): Promise<void> {
    // An account switch can immediately navigate away after sign-out.
    const session = this.session();
    await this.stopPushForCurrentSession();
    if (
      session?.user.id !== this.session()?.user.id ||
      this.sessionId(session) !== this.sessionId(this.session())
    )
      return;
    const { error } = await this.supabase.auth.signOut({ scope });
    // The local SDK path removes the browser session before revoking it remotely.
    if (error && (scope !== 'local' || this.session())) throw error;
  }
}
