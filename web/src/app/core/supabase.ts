import { InjectionToken } from '@angular/core';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { environment } from '../../environments/environment';
import type { Database } from '../data/database.types';

export type AppSupabaseClient = SupabaseClient<Database>;

/** The single Supabase client. Uses the PUBLIC publishable key only; RLS does the rest. */
export const SUPABASE = new InjectionToken<AppSupabaseClient>('SUPABASE', {
  providedIn: 'root',
  factory: () =>
    createClient<Database>(environment.supabaseUrl, environment.supabasePublishableKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        // Google sign-in returns with ?code=… which supabase-js exchanges (PKCE).
        detectSessionInUrl: true,
        flowType: 'pkce',
      },
    }),
});
