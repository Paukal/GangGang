import { Injectable, computed, inject, signal } from '@angular/core';
import { decodeJwt } from 'jose';
import type { AuthChangeEvent, Session } from '@supabase/supabase-js';
import {
  activePushSession,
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
  private readonly accountGeneration = signal(0);
  /** Changes when the signed-in identity changes. Ordinary token refresh keeps the generation. */
  readonly generation = this.accountGeneration.asReadonly();
  private readonly reloadNeeded = signal(false);
  readonly reloadRequired = this.reloadNeeded.asReadonly();
  private signingOutHere = false;
  private retiringPushId: string | null = null;

  /** Resolves once the stored session (or one returned from Google) is known. */
  readonly ready: Promise<void>;

  constructor() {
    this.supabase.auth.onAuthStateChange((event, session) => {
      const before = this.session();
      const previous = this.sessionId(before);
      const id = this.sessionId(session);
      this.lastEvent.set(event);
      this.applySession(session);
      const user = session?.user.id;
      const expires = (session?.expires_at ?? 0) * 1000;
      const ended =
        event === 'SIGNED_OUT' || before?.user.id !== user || (previous && id && previous !== id);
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
      // An auth callback can already have supplied a newer session.
      if (this.lastEvent() === null) this.applySession(data.session);
    });
  }

  private applySession(session: Session | null): void {
    const before = this.session();
    if (
      before?.user.id !== session?.user.id ||
      this.sessionId(before) !== this.sessionId(session)
    ) {
      this.accountGeneration.update((value) => value + 1);
      // Explicit local sign-out has already removed local keys and owns its next navigation
      // (including the invitation page's redirect to Google).
      if (before && (session || !this.signingOutHere)) this.reloadNeeded.set(true);
    }
    this.session.set(session);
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

  /** Restore a missing worker mirror after an update or a transient storage error. */
  async ensurePushSession(): Promise<boolean> {
    const snapshot = this.session();
    const user = snapshot?.user.id;
    const id = this.sessionId(snapshot);
    const generation = this.generation();
    const current = () => generation === this.generation() && this.retiringPushId !== id;
    if (!user || !id || !current()) return false;
    if ((await activePushSession(user)) === id) return current();
    if (!current()) return false;

    // A cached tab can miss a cross-tab auth event while suspended. Check the SDK's
    // current stored session before repairing worker state from this page.
    const { data, error } = await this.supabase.auth.getSession();
    const session = data.session;
    if (error || session?.user.id !== user || this.sessionId(session) !== id || !current())
      return false;
    await rememberPreviewSession(
      { user, id, expires: (session.expires_at ?? 0) * 1000 },
      undefined,
      true,
    );
    return (await activePushSession(user)) === id && current();
  }

  async stopPushForCurrentSession(): Promise<boolean> {
    const sessionId = this.sessionId(this.session());
    this.retiringPushId = sessionId;
    const cleared = await retirePushSession(sessionId ?? undefined);
    await closeOtherNotifications();
    return cleared;
  }

  async signOut(scope: 'global' | 'local' = 'global'): Promise<void> {
    // An account switch can immediately navigate away after sign-out.
    const generation = this.generation();
    await this.stopPushForCurrentSession();
    if (this.generation() !== generation) return;
    this.signingOutHere = true;
    try {
      const { error } = await this.supabase.auth.signOut({ scope });
      // The local SDK path removes the browser session before revoking it remotely.
      if (error && (scope !== 'local' || this.session())) throw error;
    } finally {
      this.signingOutHere = false;
    }
  }
}
