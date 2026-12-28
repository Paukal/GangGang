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
export const POINTS = {
  attended: 10,
  organized: 20,
  failed: -20,
  photo: 5,
  edit: 2,
  nickname: 2,
  gamble: 1,
} as const;

export type Period = 'all' | 'month' | 'week';

/** A leaderboard row: points for the period, rank, and (all-time) streaks. */
export interface Standing extends Score {
  rank: number;
  attend_streak: number;
  organize_streak: number;
}

/** One change to someone's points. */
export interface PointsEntry {
  id: string;
  kind: 'attended' | 'organized' | 'failed' | 'photo' | 'edit' | 'nickname' | 'gamble';
  delta: number;
  /** Points per unit when not the usual (day turns: 5 attended, 10 organized). */
  points: number | null;
  reason: string | null;
  source: 'auto' | 'admin';
  created_at: string;
}

/** "🔥 4 events in a row", "⭐ 2 meets organized in a row". */
export function streakBadges(s: Pick<Standing, 'attend_streak' | 'organize_streak'>): string[] {
  const out: string[] = [];
  if (s.attend_streak >= 3) out.push(`🔥 ${s.attend_streak} events in a row`);
  if (s.organize_streak >= 2) out.push(`⭐ ${s.organize_streak} meets organized in a row`);
  return out;
}

export function emptyStanding(userId: string): Standing {
  return {
    user_id: userId,
    attended: 0,
    organized: 0,
    failed: 0,
    points: 0,
    rank: 0,
    attend_streak: 0,
    organize_streak: 0,
  };
}

@Injectable({ providedIn: 'root' })
export class ScoresData {
  private readonly supabase = inject(SUPABASE);

  /** Everyone's score in the club. */
  async forClub(clubId: string): Promise<Score[]> {
    const { data, error } = await this.supabase.rpc('club_scores', { p_club_id: clubId });
    if (error) throw error;
    return data ?? [];
  }

  /** Ranked points for all time, this month or this week (points are never reset). */
  async leaderboard(clubId: string, period: Period = 'all'): Promise<Standing[]> {
    const { data, error } = await this.supabase.rpc('club_leaderboard', {
      p_club_id: clubId,
      p_period: period,
    });
    if (error) throw error;
    return data ?? [];
  }

  /** A member's all-time standing, and how many are ranked. */
  async forMember(clubId: string, userId: string): Promise<{ standing: Standing; of: number }> {
    const all = await this.leaderboard(clubId, 'all');
    return {
      standing: all.find((s) => s.user_id === userId) ?? emptyStanding(userId),
      of: all.length,
    };
  }

  /** Every change to a member's points, newest first. */
  async history(clubId: string, userId: string): Promise<PointsEntry[]> {
    const { data, error } = await this.supabase
      .from('points_ledger')
      .select('id, kind, delta, points, reason, source, created_at')
      .eq('club_id', clubId)
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(200);
    if (error) throw error;
    return (data ?? []) as PointsEntry[];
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
