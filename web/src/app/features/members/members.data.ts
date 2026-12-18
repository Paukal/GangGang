import { Injectable, inject } from '@angular/core';
import { SUPABASE } from '../../core/supabase';
import { displayName } from '../../core/club.service';
import type { Enums, Tables } from '../../data/database.types';

export type MemberRow = Pick<
  Tables<'club_members'>,
  'id' | 'user_id' | 'role' | 'status' | 'member_since'
> & {
  profile: Pick<
    Tables<'profiles'>,
    | 'first_name'
    | 'last_name'
    | 'nickname'
    | 'email'
    | 'avatar_path'
    | 'avatar_url'
    | 'last_seen_at'
  >;
};

/** A member with everything shown on their profile page. */
export type MemberDetail = MemberRow & {
  profile: MemberRow['profile'] & Pick<Tables<'profiles'>, 'birthday'>;
};

/** Club roster queries (RLS limits results to the caller's club). */
@Injectable({ providedIn: 'root' })
export class MembersData {
  private readonly supabase = inject(SUPABASE);

  async list(clubId: string, statuses: Enums<'member_status'>[]): Promise<MemberRow[]> {
    const { data, error } = await this.supabase
      .from('club_members')
      .select(
        'id, user_id, role, status, member_since, profile:profiles!club_members_user_id_fkey(first_name, last_name, nickname, email, avatar_path, avatar_url, last_seen_at)',
      )
      .eq('club_id', clubId)
      .in('status', statuses);
    if (error) throw error;
    return (data as unknown as MemberRow[]).sort((a, b) =>
      displayName(a.profile).localeCompare(displayName(b.profile), 'lt'),
    );
  }

  /** One member of the club with their full profile, or null. */
  async get(clubId: string, userId: string): Promise<MemberDetail | null> {
    const { data, error } = await this.supabase
      .from('club_members')
      .select(
        'id, user_id, role, status, member_since, profile:profiles!club_members_user_id_fkey(first_name, last_name, nickname, email, avatar_path, avatar_url, last_seen_at, birthday)',
      )
      .eq('club_id', clubId)
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw error;
    return data as unknown as MemberDetail | null;
  }

  /** Anyone in the club can set or clear (null/blank) anyone's nickname. */
  async setNickname(userId: string, nickname: string | null): Promise<void> {
    const { error } = await this.supabase.rpc('set_nickname', {
      p_user_id: userId,
      p_nickname: (nickname?.trim() || null) as string,
    });
    if (error) throw error;
  }
}
