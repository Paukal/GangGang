import { Injectable, inject } from '@angular/core';
import { SUPABASE } from '../../core/supabase';
import type { Tables } from '../../data/database.types';

export type Activity = Pick<
  Tables<'club_activity'>,
  'id' | 'actor_id' | 'kind' | 'target_id' | 'score' | 'emoji' | 'detail' | 'created_at' | 'week_id'
>;

/** "Latest activity" on Home: written by the database, read here. */
@Injectable({ providedIn: 'root' })
export class ActivityData {
  private readonly supabase = inject(SUPABASE);

  async latest(clubId: string, limit = 12): Promise<Activity[]> {
    const { data, error } = await this.supabase
      .from('club_activity')
      .select('id, actor_id, kind, target_id, score, emoji, detail, created_at, week_id')
      .eq('club_id', clubId)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) throw error;
    return data ?? [];
  }

  /** The meet that was organized that week (for "Tomas organized Bowling"). */
  async weekEvent(weekId: string): Promise<string | null> {
    const { data: week } = await this.supabase
      .from('weeks')
      .select('club_id, week_start')
      .eq('id', weekId)
      .maybeSingle();
    if (!week) return null;
    const { data } = await this.supabase
      .from('events')
      .select('id')
      .eq('club_id', week.club_id)
      .eq('week_start', week.week_start)
      .eq('status', 'scheduled')
      .order('starts_at')
      .limit(1);
    return data?.[0]?.id ?? null;
  }
}
