import { Injectable, inject } from '@angular/core';
import { SUPABASE } from '../../core/supabase';
import type { Tables } from '../../data/database.types';

type ProfileBits = Pick<
  Tables<'profiles'>,
  'first_name' | 'last_name' | 'nickname' | 'email' | 'avatar_path' | 'avatar_url'
>;

export type RotationEntry = Tables<'organizer_rotation'> & { profile: ProfileBits };
export type Assignment = Tables<'organizer_assignments'> & {
  week: Pick<Tables<'weeks'>, 'week_start' | 'closes_at'>;
  profile: ProfileBits;
};
export interface PreviewEntry {
  week_start: string;
  user_id: string;
  assigned: boolean;
}

const PROFILE = 'first_name, last_name, nickname, email, avatar_path, avatar_url';

@Injectable({ providedIn: 'root' })
export class RotationData {
  private readonly supabase = inject(SUPABASE);

  async rotation(clubId: string): Promise<RotationEntry[]> {
    const { data, error } = await this.supabase
      .from('organizer_rotation')
      .select(`*, profile:profiles(${PROFILE})`)
      .eq('club_id', clubId)
      .order('position');
    if (error) throw error;
    return data as unknown as RotationEntry[];
  }

  async assignmentForWeek(weekId: string): Promise<Assignment | null> {
    const { data, error } = await this.supabase
      .from('organizer_assignments')
      .select(
        `*, week:weeks(week_start, closes_at), profile:profiles!organizer_assignments_user_id_fkey(${PROFILE})`,
      )
      .eq('week_id', weekId)
      .maybeSingle();
    if (error) throw error;
    return data as unknown as Assignment | null;
  }

  /** Most recent first. */
  async history(clubId: string, limit = 20): Promise<Assignment[]> {
    const { data, error } = await this.supabase
      .from('organizer_assignments')
      .select(
        `*, week:weeks!inner(week_start, closes_at), profile:profiles!organizer_assignments_user_id_fkey(${PROFILE})`,
      )
      .eq('club_id', clubId)
      .order('week(week_start)', { ascending: false })
      .limit(limit);
    if (error) throw error;
    return data as unknown as Assignment[];
  }

  async preview(clubId: string, count = 4): Promise<PreviewEntry[]> {
    const { data, error } = await this.supabase.rpc('preview_rotation', {
      p_club_id: clubId,
      p_count: count,
    });
    if (error) throw error;
    return data;
  }

  async requestReplacement(weekId: string, note: string): Promise<void> {
    const { error } = await this.supabase.rpc('request_organizer_replacement', {
      p_week_id: weekId,
      p_note: note,
    });
    if (error) throw error;
  }

  async takeOver(weekId: string): Promise<void> {
    const { error } = await this.supabase.rpc('take_over_organizer', { p_week_id: weekId });
    if (error) throw error;
  }

  async override(weekId: string, userId: string): Promise<void> {
    const { error } = await this.supabase.rpc('override_organizer', {
      p_week_id: weekId,
      p_user_id: userId,
    });
    if (error) throw error;
  }

  async setOrder(clubId: string, userIds: string[]): Promise<void> {
    const { error } = await this.supabase.rpc('set_rotation_order', {
      p_club_id: clubId,
      p_user_ids: userIds,
    });
    if (error) throw error;
  }

  async setEligible(clubId: string, userId: string, eligible: boolean): Promise<void> {
    const { error } = await this.supabase
      .from('organizer_rotation')
      .update({ eligible })
      .eq('club_id', clubId)
      .eq('user_id', userId);
    if (error) throw error;
  }
}
