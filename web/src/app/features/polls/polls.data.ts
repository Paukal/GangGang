import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { SUPABASE } from '../../core/supabase';
import type { Tables } from '../../data/database.types';

export type PollOption = Tables<'poll_options'>;
export interface PollVote {
  option_id: string;
  user_id: string;
}
/** Internal SQL helpers show up as computed fields in the generated types; drop them. */
export type Poll = Omit<Tables<'polls'>, 'poll_is_open' | 'check_poll_writable'> & {
  options: PollOption[];
  votes: PollVote[];
};

export interface NewPoll {
  clubId: string;
  channelId?: string;
  eventId?: string;
  question: string;
  options: string[];
  closesAt: string | null;
}

const POLL_SELECT = '*, options:poll_options(*), votes:poll_votes(option_id, user_id)';

/** Open = not resolved and the deadline (if any) hasn't passed. Same rule as the database. */
export function isPollOpen(p: Pick<Poll, 'resolved_at' | 'closes_at'>, now = Date.now()): boolean {
  return !p.resolved_at && (!p.closes_at || Date.parse(p.closes_at) > now);
}

function sortOptions(p: Poll): Poll {
  p.options.sort((a, b) => a.position - b.position);
  return p;
}

@Injectable({ providedIn: 'root' })
export class PollsData {
  private readonly supabase = inject(SUPABASE);

  /** Unresolved polls of a channel, oldest first (pinned above the composer). */
  async openForChannel(channelId: string): Promise<Poll[]> {
    const { data, error } = await this.supabase
      .from('polls')
      .select(POLL_SELECT)
      .eq('channel_id', channelId)
      .is('resolved_at', null)
      .order('created_at');
    if (error) throw error;
    return (data as unknown as Poll[]).map(sortOptions);
  }

  /** All polls of an event, newest first. */
  async forEvent(eventId: string): Promise<Poll[]> {
    const { data, error } = await this.supabase
      .from('polls')
      .select(POLL_SELECT)
      .eq('event_id', eventId)
      .order('created_at', { ascending: false });
    if (error) throw error;
    return (data as unknown as Poll[]).map(sortOptions);
  }

  async get(id: string): Promise<Poll | null> {
    const { data, error } = await this.supabase
      .from('polls')
      .select(POLL_SELECT)
      .eq('id', id)
      .maybeSingle();
    if (error) throw error;
    return data ? sortOptions(data as unknown as Poll) : null;
  }

  /** `requestId` makes a retried submit return the same poll. */
  async create(requestId: string, p: NewPoll): Promise<Tables<'polls'>> {
    const { data, error } = await this.supabase.rpc('create_poll', {
      p_club_id: p.clubId,
      p_request_id: requestId,
      p_channel_id: (p.channelId ?? null) as string,
      p_event_id: (p.eventId ?? null) as string,
      p_question: p.question,
      p_options: p.options,
      p_closes_at: p.closesAt as string,
    });
    if (error) throw error;
    return data as Tables<'polls'>;
  }

  async vote(optionId: string, vote: boolean): Promise<void> {
    const { error } = await this.supabase.rpc('set_poll_vote', {
      p_option_id: optionId,
      p_vote: vote,
    });
    if (error) throw error;
  }

  async addOption(pollId: string, label: string): Promise<void> {
    const { error } = await this.supabase.rpc('add_poll_option', {
      p_poll_id: pollId,
      p_label: label,
    });
    if (error) throw error;
  }

  async resolve(pollId: string): Promise<void> {
    const { error } = await this.supabase.rpc('resolve_poll', { p_poll_id: pollId });
    if (error) throw error;
  }

  async remove(pollId: string): Promise<void> {
    const { error } = await this.supabase.rpc('delete_poll', { p_poll_id: pollId });
    if (error) throw error;
  }

  /**
   * Emits when any poll, option or vote in the club changes (and after (re)connecting).
   * Clubs are small, so callers simply reload what they show.
   */
  changes(clubId: string, key: string): Observable<void> {
    return new Observable<void>((subscriber) => {
      const filter = `club_id=eq.${clubId}`;
      const next = () => subscriber.next();
      const channel = this.supabase
        .channel(`polls:${key}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'polls', filter }, next)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'poll_options', filter },
          next,
        )
        .on('postgres_changes', { event: '*', schema: 'public', table: 'poll_votes', filter }, next)
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') next();
        });
      return () => void this.supabase.removeChannel(channel);
    });
  }
}
