import { Injectable, inject } from '@angular/core';
import { SUPABASE } from '../../core/supabase';
import type { Enums, Tables } from '../../data/database.types';

export type MemberRow = Pick<
  Tables<'club_members'>,
  'id' | 'user_id' | 'role' | 'status' | 'member_since'
> & {
  profile: Pick<
    Tables<'profiles'>,
    'first_name' | 'last_name' | 'email' | 'avatar_path' | 'avatar_url'
  >;
};

/** Club roster queries (RLS limits results to the caller's club). */
@Injectable({ providedIn: 'root' })
export class MembersData {
  private readonly supabase = inject(SUPABASE);

  async list(clubId: string, statuses: Enums<'member_status'>[]): Promise<MemberRow[]> {
    const { data, error } = await this.supabase
      .from('club_members')
      .select(
        'id, user_id, role, status, member_since, profile:profiles!club_members_user_id_fkey(first_name, last_name, email, avatar_path, avatar_url)',
      )
      .eq('club_id', clubId)
      .in('status', statuses);
    if (error) throw error;
    return (data as unknown as MemberRow[]).sort((a, b) =>
      `${a.profile.first_name} ${a.profile.last_name}`.localeCompare(
        `${b.profile.first_name} ${b.profile.last_name}`,
        'lt',
      ),
    );
  }
}
