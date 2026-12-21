import { Injectable, inject } from '@angular/core';
import { SUPABASE } from '../../core/supabase';
import type { Tables } from '../../data/database.types';

export type Activity = Pick<
  Tables<'club_activity'>,
  'id' | 'actor_id' | 'kind' | 'target_id' | 'score' | 'emoji' | 'detail' | 'created_at'
>;

/** "Latest activity" on Home: written by the database, read here. */
@Injectable({ providedIn: 'root' })
export class ActivityData {
  private readonly supabase = inject(SUPABASE);

  async latest(clubId: string, limit = 12): Promise<Activity[]> {
    const { data, error } = await this.supabase
      .from('club_activity')
      .select('id, actor_id, kind, target_id, score, emoji, detail, created_at')
      .eq('club_id', clubId)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) throw error;
    return data ?? [];
  }
}
