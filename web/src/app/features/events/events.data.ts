import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { SUPABASE } from '../../core/supabase';
import type { ClubEvent, EventCategory, EventView, RsvpState } from './events.model';

const PROFILE = 'first_name, last_name, nickname, email, avatar_path, avatar_url';
const EVENT_SELECT =
  `*, organizer:profiles!events_organizer_id_fkey(${PROFILE}), ` +
  `attendance:event_attendance(user_id, rsvp), checkins:event_checkins(user_id, source), ` +
  `photos:event_photos(count)`;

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

  /** This week's events (scheduled, not finished yet), soonest first: top of Home. */
  async thisWeek(clubId: string, weekStart: string): Promise<EventView[]> {
    const { data, error } = await this.supabase
      .from('events')
      .select(EVENT_SELECT)
      .eq('club_id', clubId)
      .eq('week_start', weekStart)
      .eq('status', 'scheduled')
      .gte('starts_at', new Date(Date.now() - ONGOING_MS).toISOString())
      .order('starts_at');
    if (error) throw error;
    return data as unknown as EventView[];
  }

  /** Events starting in [from, to) (ISO instants), soonest first: the calendar month. */
  async between(clubId: string, from: string, to: string): Promise<EventView[]> {
    const { data, error } = await this.supabase
      .from('events')
      .select(EVENT_SELECT)
      .eq('club_id', clubId)
      .gte('starts_at', from)
      .lt('starts_at', to)
      .order('starts_at')
      .limit(200);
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

  /** Pinned events that haven't finished yet, soonest first (Home screen). */
  async pinned(clubId: string): Promise<EventView[]> {
    const { data, error } = await this.supabase
      .from('events')
      .select(EVENT_SELECT)
      .eq('club_id', clubId)
      .eq('pinned', true)
      .eq('status', 'scheduled')
      .gte('starts_at', new Date(Date.now() - ONGOING_MS).toISOString())
      .order('starts_at');
    if (error) throw error;
    return data as unknown as EventView[];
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
      p_host_id: null as unknown as string,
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
      p_host_id: null as unknown as string,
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

  /** Put the event on the map (or take it off with nulls). */
  async setSpot(id: string, lat: number | null, lng: number | null): Promise<void> {
    const { error } = await this.supabase.rpc('set_event_spot', {
      p_event_id: id,
      p_lat: lat as number,
      p_lng: lng as number,
    });
    if (error) throw error;
  }

  /** Is anything on now (with a map spot) that I'm not checked in to? */
  async autoCheckInPending(): Promise<boolean> {
    const { data, error } = await this.supabase.rpc('auto_check_in_pending');
    if (error) throw error;
    return !!data;
  }

  /** Check in to whatever is on near this spot. Returns the events it checked me in to. */
  async autoCheckIn(
    lat: number,
    lng: number,
    accuracy: number,
  ): Promise<{ event_id: string; title: string }[]> {
    const { data, error } = await this.supabase.rpc('auto_check_in', {
      p_lat: lat,
      p_lng: lng,
      p_accuracy: accuracy,
    });
    if (error) throw error;
    return data ?? [];
  }

  /** "I'm here" (or undo it) during the event. */
  async checkIn(id: string, here = true): Promise<void> {
    const { error } = await this.supabase.rpc('check_in', { p_event_id: id, p_here: here });
    if (error) throw error;
  }

  /** The organizer (or an admin) says who came; final, points are given right away. */
  async confirmAttendance(id: string, userIds: string[]): Promise<void> {
    const { error } = await this.supabase.rpc('confirm_attendance', {
      p_event_id: id,
      p_user_ids: userIds,
    });
    if (error) throw error;
  }

  /** Admins only (enforced by the database). */
  /** Admins: who organized it (e.g. a past event someone else ran). */
  async setOrganizer(id: string, userId: string): Promise<void> {
    const { error } = await this.supabase.rpc('set_event_organizer', {
      p_event_id: id,
      p_user_id: userId,
    });
    if (error) throw error;
  }

  async setPinned(id: string, pinned: boolean): Promise<void> {
    const { error } = await this.supabase.rpc('set_event_pinned', {
      p_event_id: id,
      p_pinned: pinned,
    });
    if (error) throw error;
  }

  /** Emits when the event or its RSVPs change (and after reconnecting). */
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
          { event: '*', schema: 'public', table: 'event_checkins', filter: byEvent },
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
