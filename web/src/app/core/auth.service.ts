import { Injectable, computed, inject, signal } from '@angular/core';
import type { AuthChangeEvent, Session } from '@supabase/supabase-js';
import { SUPABASE } from './supabase';

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly supabase = inject(SUPABASE);

  readonly session = signal<Session | null>(null);
  readonly lastEvent = signal<AuthChangeEvent | null>(null);
  readonly user = computed(() => this.session()?.user ?? null);
  readonly isAuthenticated = computed(() => this.session() !== null);

  /** Resolves once the stored session (or a session from an invite/recovery link) is known. */
  readonly ready: Promise<void>;

  constructor() {
    this.supabase.auth.onAuthStateChange((event, session) => {
      this.lastEvent.set(event);
      this.session.set(session);
    });
    this.ready = this.supabase.auth.getSession().then(({ data }) => {
      this.session.set(data.session);
    });
  }

  async signIn(email: string, password: string): Promise<void> {
    const { error } = await this.supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    if (error) throw error;
  }

  async signOut(): Promise<void> {
    await this.supabase.auth.signOut();
  }

  async sendPasswordReset(email: string): Promise<void> {
    const { error } = await this.supabase.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: `${location.origin}/auth/set-password`,
    });
    if (error) throw error;
  }

  /** Sets a new password and activates a pending invitation, if any. */
  async setPassword(password: string): Promise<void> {
    const { error } = await this.supabase.auth.updateUser({ password });
    if (error) throw error;
    const { error: rpcError } = await this.supabase.rpc('accept_invitation');
    if (rpcError) throw rpcError;
  }
}
