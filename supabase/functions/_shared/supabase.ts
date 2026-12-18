// Supabase clients for Edge Functions. The service-role key is injected by the
// platform and never leaves the server.
import { createClient, type SupabaseClient, type User } from 'npm:@supabase/supabase-js@2';
import { HttpError } from './http.ts';

function env(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing env ${name}`);
  return value;
}

export function adminClient(): SupabaseClient {
  return createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/** Resolves the calling user from the request's bearer token, or throws 401. */
export async function requireUser(req: Request, admin: SupabaseClient): Promise<User> {
  const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) throw new HttpError(401, 'unauthenticated', 'Missing bearer token');
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) throw new HttpError(401, 'unauthenticated', 'Invalid session');
  return data.user;
}

/** Returns the club id where the user is an active admin, or throws 403. */
export async function requireAdminClub(admin: SupabaseClient, userId: string): Promise<string> {
  const { data, error } = await admin
    .from('club_members')
    .select('club_id')
    .eq('user_id', userId)
    .eq('role', 'admin')
    .eq('status', 'active')
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new HttpError(403, 'forbidden', 'Administrator role required');
  return data.club_id as string;
}

export function appUrl(): string {
  return (Deno.env.get('APP_URL') ?? 'http://localhost:4200').replace(/\/$/, '');
}
