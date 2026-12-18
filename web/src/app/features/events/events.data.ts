import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { SUPABASE } from '../../core/supabase';
import type { ClubEvent, EventCategory, EventView, RsvpState, Topic } from './events.model';

const PROFILE = 'first_name, last_name, email, avatar_path, avatar_url';
const EVENT_SELECT =
  `*, organizer:profiles!events_organizer_id_fkey(${PROFILE}), ` +
  `host:profiles!events_host_id_fkey(${PROFILE}), attendance:event_attendance(user_id, rsvp)`;

/** Events still "current" for this long after they start when they have no end time. */
const ONGOING_MS = 4 * 3_600_000;

export interface EventInput {
  category: EventCategory;
  title: string;
  description: string;
  startsAt: string;
  endsAt: string | null;
  location: string;
  externalUrl: string | null;
  hostId: string | null;
}

@Injectable({ providedIn: 'root' })
export class EventsData {
  private readonly supabase = inject(SUPABASE);

  /** Scheduled and cancelled events that haven't finished, soonest first. */
  async upcoming(clubId: string, limit = 50): Promise<EventView[]> {
    const { data, error } = await this.supabase
      .from('events')
      .select(EVENT_SELECT)
      .eq('club_id', clubId)
      .gte('starts_at', new Date(Date.now() - ONGOING_MS).toISOString())
      .order('starts_at')
      .limit(limit);
    if (error) throw error;
    return data as unknown as EventView[];
  }

  /** Past events, most recent first; page with `before` = last item's starts_at. */
  async past(clubId: string, before?: string, limit = 20): Promise<EventView[]> {
    const { data, error } = await this.supabase
      .from('events')
      .select(EVENT_SELECT)
      .eq('club_id', clubId)
      .lt('starts_at', before ?? new Date(Date.now() - ONGOING_MS).toISOString())
      .order('starts_at', { ascending: false })
      .limit(limit);
    if (error) throw error;
    return data as unknown as EventView[];
  }

  /** Monthly Tables (newest first) with their topics, for the archive. */
  async monthlyTables(
    clubId: string,
    limit = 24,
  ): Promise<(EventView & { topics: Pick<Topic, 'id' | 'title' | 'selected'>[] })[]> {
    const { data, error } = await this.supabase
      .from('events')
      .select(`${EVENT_SELECT}, topics:discussion_topics(id, title, selected)`)
      .eq('club_id', clubId)
      .eq('category', 'monthly_table')
      .order('starts_at', { ascending: false })
      .limit(limit);
    if (error) throw error;
    return data as unknown as (EventView & {
      topics: Pick<Topic, 'id' | 'title' | 'selected'>[];
    })[];
  }

  async get(id: string): Promise<EventView | null> {
    const { data, error } = await this.supabase
      .from('events')
      .select(EVENT_SELECT)
      .eq('id', id)
      .maybeSingle();
    if (error) throw error;
    return data as unknown as EventView | null;
  }

  /** Scheduled events in the given week (club-local Monday). */
  async forWeek(clubId: string, weekStart: string): Promise<ClubEvent[]> {
    const { data, error } = await this.supabase
      .from('events')
      .select('*')
      .eq('club_id', clubId)
      .eq('week_start', weekStart)
      .eq('status', 'scheduled');
    if (error) throw error;
    return data;
  }

  /** `requestId` makes a retried submit return the same event instead of a duplicate. */
  async create(clubId: string, requestId: string, input: EventInput): Promise<ClubEvent> {
    const { data, error } = await this.supabase.rpc('create_event', {
      p_club_id: clubId,
      p_request_id: requestId,
      p_category: input.category,
      p_title: input.title,
      p_description: input.description,
      p_starts_at: input.startsAt,
      p_ends_at: input.endsAt as string,
      p_location: input.location,
      p_external_url: input.externalUrl as string,
      p_host_id: input.hostId as string,
    });
    if (error) throw error;
    return data as ClubEvent;
  }

  async update(id: string, input: EventInput): Promise<ClubEvent> {
    const { data, error } = await this.supabase.rpc('update_event', {
      p_event_id: id,
      p_category: input.category,
      p_title: input.title,
      p_description: input.description,
      p_starts_at: input.startsAt,
      p_ends_at: input.endsAt as string,
      p_location: input.location,
      p_external_url: input.externalUrl as string,
      p_host_id: input.hostId as string,
    });
    if (error) throw error;
    return data as ClubEvent;
  }

  async cancel(id: string, reason: string | null): Promise<void> {
    const { error } = await this.supabase.rpc('cancel_event', {
      p_event_id: id,
      p_reason: reason as string,
    });
    if (error) throw error;
  }

  async setRsvp(id: string, rsvp: RsvpState): Promise<void> {
    const { error } = await this.supabase.rpc('set_rsvp', { p_event_id: id, p_rsvp: rsvp });
    if (error) throw error;
  }

  // ------------------------------------------------------------- topics

  async topics(eventId: string): Promise<Topic[]> {
    const { data, error } = await this.supabase
      .from('discussion_topics')
      .select(
        `*, proposer:profiles!discussion_topics_proposed_by_fkey(${PROFILE}), votes:discussion_topic_votes(user_id)`,
      )
      .eq('event_id', eventId)
      .order('created_at');
    if (error) throw error;
    return data as unknown as Topic[];
  }

  async proposeTopic(eventId: string, title: string, details: string): Promise<void> {
    const { error } = await this.supabase.rpc('propose_topic', {
      p_event_id: eventId,
      p_title: title,
      p_details: details,
    });
    if (error) throw error;
  }

  async vote(topicId: string, vote: boolean): Promise<void> {
    const { error } = await this.supabase.rpc('set_topic_vote', {
      p_topic_id: topicId,
      p_vote: vote,
    });
    if (error) throw error;
  }

  async select(topicId: string, selected: boolean): Promise<void> {
    const { error } = await this.supabase.rpc('select_topic', {
      p_topic_id: topicId,
      p_selected: selected,
    });
    if (error) throw error;
  }

  async deleteTopic(topicId: string): Promise<void> {
    const { error } = await this.supabase.rpc('delete_topic', { p_topic_id: topicId });
    if (error) throw error;
  }

  /** Emits when the event, its RSVPs or its topics/votes change (and after reconnecting). */
  changes(eventId: string): Observable<void> {
    return new Observable<void>((subscriber) => {
      const byEvent = `event_id=eq.${eventId}`;
      let warmup: ReturnType<typeof setTimeout> | undefined;
      const next = () => subscriber.next();
      const channel = this.supabase
        .channel(`event:${eventId}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'events', filter: `id=eq.${eventId}` },
          next,
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'event_attendance', filter: byEvent },
          next,
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'discussion_topics', filter: byEvent },
          next,
        )
        // Votes have no event_id; RLS limits them to the club, and clubs are small.
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'discussion_topic_votes' },
          next,
        )
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') {
            next();
            clearTimeout(warmup);
            warmup = setTimeout(next, 3000);
          }
        });
      return () => {
        clearTimeout(warmup);
        void this.supabase.removeChannel(channel);
      };
    });
  }
}
