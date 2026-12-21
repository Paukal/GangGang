import { Injectable, inject } from '@angular/core';
import { SUPABASE } from '../../core/supabase';

export interface Score {
  user_id: string;
  attended: number;
  organized: number;
  failed: number;
  points: number;
}

/** Points per thing (same rule as the database's club_scores()). */
export const POINTS = { attended: 10, organized: 20, failed: -20 } as const;

@Injectable({ providedIn: 'root' })
export class ScoresData {
  private readonly supabase = inject(SUPABASE);

  /** Everyone's score in the club. */
  async forClub(clubId: string): Promise<Score[]> {
    const { data, error } = await this.supabase.rpc('club_scores', { p_club_id: clubId });
    if (error) throw error;
    return data ?? [];
  }

  async forMember(clubId: string, userId: string): Promise<Score> {
    const all = await this.forClub(clubId);
    return (
      all.find((s) => s.user_id === userId) ?? {
        user_id: userId,
        attended: 0,
        organized: 0,
        failed: 0,
        points: 0,
      }
    );
  }

  /** Admins only (enforced by the database): the difference is saved with the reason. */
  async set(
    clubId: string,
    userId: string,
    n: { attended: number; organized: number; failed: number },
    reason: string,
  ): Promise<void> {
    const { error } = await this.supabase.rpc('set_member_score', {
      p_club_id: clubId,
      p_user_id: userId,
      p_attended: n.attended,
      p_organized: n.organized,
      p_failed: n.failed,
      p_reason: reason,
    });
    if (error) throw error;
  }
}
