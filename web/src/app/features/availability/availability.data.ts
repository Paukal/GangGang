import { Injectable, inject, signal } from '@angular/core';
import { Observable } from 'rxjs';
import { SUPABASE } from '../../core/supabase';
import type { Json } from '../../data/database.types';
import type {
  AvailabilityRow,
  AvailabilityState,
  DayDraft,
  MoodDraft,
  MoodRow,
  Week,
  WeekSummary,
} from './availability.model';
import type { Assignment } from '../rotation/rotation.data';

/** What `home_week` returns. */
export interface HomeWeek {
  week: Week;
  summary: WeekSummary;
  organizer: Assignment | null;
  /** Who organizes after the current turn (from the rotation; may change). */
  next_organizer: { week_start: string; ends_on: string; user_id: string } | null;
  submitted: boolean;
  has_week_event: boolean;
  moods: MoodRow[];
  /** I filled in all of last week, so "Same as last week" works. */
  can_repeat: boolean;
  /** Upcoming events (next 14 days) I haven't answered. */
  rsvp_pending: { id: string; title: string; starts_at: string }[];
  /** Open polls I haven't voted in (chat polls have a slug, event polls an event_id). */
  polls_pending: {
    id: string;
    question: string;
    slug: string | null;
    kind: string | null;
    event_id: string | null;
  }[];
  /** Birthdays today (0) and in the next 7 days. */
  birthdays: { user_id: string; days: number }[];
}

/** A comment on someone's mood. */
export interface MoodReply {
  id: string;
  author_id: string;
  user_id: string;
  body: string;
  created_at: string;
}

@Injectable({ providedIn: 'root' })
export class AvailabilityData {
  private readonly supabase = inject(SUPABASE);

  /** Ensures this/next week exist and this week has an organizer; returns this week. */
  async ensureCurrentWeek(clubId: string): Promise<Week> {
    const { data, error } = await this.supabase.rpc('ensure_current_week', { p_club_id: clubId });
    if (error) throw error;
    return data as Week;
  }

  /**
   * Everything Home shows for the current week, in one request (creates the week if needed).
   * Same data and same RLS as the separate queries.
   */
  async homeWeek(clubId: string): Promise<HomeWeek> {
    const { data, error } = await this.supabase.rpc('home_week', { p_club_id: clubId });
    if (error) throw error;
    return data as unknown as HomeWeek;
  }

  /** Copies my answers from last week into this week (moods aren't copied). */
  async repeatLastWeek(weekId: string): Promise<void> {
    const { error } = await this.supabase.rpc('repeat_last_week', { p_week_id: weekId });
    if (error) throw error;
  }

  /** Everyone's answers for the weeks starting in [fromMonday, toMonday] (the calendar). */
  async range(
    clubId: string,
    fromMonday: string,
    toMonday: string,
  ): Promise<
    {
      week_start: string;
      closes_at: string;
      rows: Pick<AvailabilityRow, 'user_id' | 'day' | 'state'>[];
    }[]
  > {
    const { data, error } = await this.supabase
      .from('weeks')
      .select('week_start, closes_at, rows:weekly_availability(user_id, day, state)')
      .eq('club_id', clubId)
      .gte('week_start', fromMonday)
      .lte('week_start', toMonday);
    if (error) throw error;
    return data;
  }

  /** One day of my availability (null clears it); the week is created if needed. */
  async setMyDay(clubId: string, date: string, state: AvailabilityState | null): Promise<void> {
    const { error } = await this.supabase.rpc('set_my_day', {
      p_club_id: clubId,
      p_date: date,
      p_state: state as AvailabilityState,
    });
    if (error) throw error;
  }

  /** A future week (created if nobody opened it yet). */
  async ensureFutureWeek(clubId: string, weekStart: string): Promise<Week> {
    const { data, error } = await this.supabase.rpc('ensure_future_week', {
      p_club_id: clubId,
      p_week_start: weekStart,
    });
    if (error) throw error;
    return data as Week;
  }

  /** My answers for a week (day → state), or null if I haven't filled it in. */
  async myDays(
    clubId: string,
    weekStart: string,
    userId: string,
  ): Promise<Record<number, AvailabilityRow['state']> | null> {
    const week = await this.getWeek(clubId, weekStart);
    if (!week) return null;
    const { data, error } = await this.supabase
      .from('weekly_availability')
      .select('day, state')
      .eq('week_id', week.id)
      .eq('user_id', userId);
    if (error) throw error;
    if (!data?.length) return null;
    return Object.fromEntries(data.map((r) => [r.day, r.state]));
  }

  async getWeek(clubId: string, weekStart: string): Promise<Week | null> {
    const { data, error } = await this.supabase
      .from('weeks')
      .select('*')
      .eq('club_id', clubId)
      .eq('week_start', weekStart)
      .maybeSingle();
    if (error) throw error;
    return data;
  }

  async getAvailability(weekId: string): Promise<AvailabilityRow[]> {
    const { data, error } = await this.supabase
      .from('weekly_availability')
      .select('*')
      .eq('week_id', weekId);
    if (error) throw error;
    return data;
  }

  /** Own mood plus moods others chose to share (RLS hides the rest). */
  async getMoods(weekId: string): Promise<MoodRow[]> {
    const { data, error } = await this.supabase
      .from('weekly_moods')
      .select('*')
      .eq('week_id', weekId);
    if (error) throw error;
    return data;
  }

  /** Who reacted with what to which mood comment this week. */
  async getMoodLikes(
    weekId: string,
  ): Promise<{ author_id: string; user_id: string; emoji: string }[]> {
    const { data, error } = await this.supabase
      .from('mood_comment_likes')
      .select('author_id, user_id, emoji')
      .eq('week_id', weekId);
    if (error) throw error;
    return data;
  }

  /** My reaction on someone's mood comment; null takes it back. */
  async setMoodReaction(weekId: string, authorId: string, emoji: string | null): Promise<void> {
    const { error } = await this.supabase.rpc('set_mood_reaction', {
      p_week_id: weekId,
      p_author_id: authorId,
      p_emoji: emoji as string,
    });
    if (error) throw error;
  }

  /** Bumped when someone here adds or removes a mood comment (every list refreshes). */
  readonly repliesChanged = signal(0);

  /** Comments on this week's moods, oldest first. */
  async getMoodReplies(weekId: string): Promise<MoodReply[]> {
    const { data, error } = await this.supabase
      .from('mood_replies')
      .select('id, author_id, user_id, body, created_at')
      .eq('week_id', weekId)
      .order('created_at');
    if (error) throw error;
    return data;
  }

  async addMoodReply(weekId: string, authorId: string, body: string): Promise<MoodReply> {
    const { data, error } = await this.supabase.rpc('add_mood_reply', {
      p_week_id: weekId,
      p_author_id: authorId,
      p_body: body,
    });
    if (error) throw error;
    this.repliesChanged.update((n) => n + 1);
    const r = data as unknown as MoodReply;
    return {
      id: r.id,
      author_id: r.author_id,
      user_id: r.user_id,
      body: r.body,
      created_at: r.created_at,
    };
  }

  async deleteMoodReply(id: string): Promise<void> {
    const { error } = await this.supabase.rpc('delete_mood_reply', { p_id: id });
    if (error) throw error;
    this.repliesChanged.update((n) => n + 1);
  }

  /** Like or unlike someone's mood comment; returns its like count. */
  async setMoodLike(weekId: string, authorId: string, liked: boolean): Promise<number> {
    const { data, error } = await this.supabase.rpc('set_mood_like', {
      p_week_id: weekId,
      p_author_id: authorId,
      p_liked: liked,
    });
    if (error) throw error;
    return data as number;
  }

  async getSummary(weekId: string): Promise<WeekSummary> {
    const { data, error } = await this.supabase.rpc('week_summary', { p_week_id: weekId });
    if (error) throw error;
    return data as unknown as WeekSummary;
  }

  async submit(weekId: string, days: DayDraft, mood: MoodDraft): Promise<void> {
    const payload = Object.entries(days).map(([day, state]) => ({ day: Number(day), state }));
    const { error } = await this.supabase.rpc('submit_week', {
      p_week_id: weekId,
      p_days: payload as unknown as Json,
      ...(mood.score
        ? { p_mood: mood.score, p_mood_comment: mood.comment.trim(), p_mood_visible: mood.visible }
        : {}),
    });
    if (error) throw error;
  }

  /** Emits whenever anyone's availability or mood for the week changes. */
  changes(weekId: string): Observable<void> {
    return new Observable<void>((subscriber) => {
      const filter = `week_id=eq.${weekId}`;
      let warmup: ReturnType<typeof setTimeout> | undefined;
      const channel = this.supabase
        .channel(`week:${weekId}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'weekly_availability', filter },
          () => subscriber.next(),
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'weekly_moods', filter },
          () => subscriber.next(),
        )
        .subscribe((status) => {
          // After (re)connecting, refetch to catch anything missed while offline,
          // and once more shortly after: the change stream can take a few seconds to warm up.
          if (status === 'SUBSCRIBED') {
            subscriber.next();
            clearTimeout(warmup);
            warmup = setTimeout(() => subscriber.next(), 3000);
          }
        });
      return () => {
        clearTimeout(warmup);
        void this.supabase.removeChannel(channel);
      };
    });
  }
}
