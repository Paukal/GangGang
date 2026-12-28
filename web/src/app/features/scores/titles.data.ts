import { Injectable, inject } from '@angular/core';
import { SUPABASE } from '../../core/supabase';

/** A title someone holds (worked out nightly from the last 30 days). */
export interface MemberTitle {
  title: string;
  user_id: string;
  emoji: string;
  name: string;
  /** Why they hold it: "42 messages between midnight and 5:00". */
  detail: string;
  since: string;
}

/** Every title there is, and how to get it. */
export interface TitleInfo {
  title: string;
  emoji: string;
  name: string;
  how: string;
}

@Injectable({ providedIn: 'root' })
export class TitlesData {
  private readonly supabase = inject(SUPABASE);

  async forClub(clubId: string): Promise<MemberTitle[]> {
    const { data, error } = await this.supabase
      .from('member_titles')
      .select('title, user_id, emoji, name, detail, since')
      .eq('club_id', clubId)
      .order('since');
    if (error) throw error;
    return data ?? [];
  }

  async forMember(clubId: string, userId: string): Promise<MemberTitle[]> {
    const { data, error } = await this.supabase
      .from('member_titles')
      .select('title, user_id, emoji, name, detail, since')
      .eq('club_id', clubId)
      .eq('user_id', userId)
      .order('since');
    if (error) throw error;
    return data ?? [];
  }

  async catalog(): Promise<TitleInfo[]> {
    const { data, error } = await this.supabase.rpc('title_catalog');
    if (error) throw error;
    return data ?? [];
  }
}
