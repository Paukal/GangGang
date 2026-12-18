import type { Enums, Tables } from '../../data/database.types';
import { CLUB_TIME_ZONE, formatClubInstant } from '../../shared/time/club-time';

export type EventCategory = Enums<'event_category'>;
export type RsvpState = Enums<'rsvp_state'>;
// Internal SQL helpers that take an event row show up as "computed fields" in the
// generated types; members can't call them, so they're not part of an event.
export type ClubEvent = Omit<
  Tables<'events'>,
  'can_manage_event' | 'event_audience' | 'event_end' | 'format_event_when'
>;

export type ProfileBits = Pick<
  Tables<'profiles'>,
  'first_name' | 'last_name' | 'email' | 'avatar_path' | 'avatar_url'
>;

export interface Attendance {
  user_id: string;
  rsvp: RsvpState;
}

/** Event with organizer, host and RSVPs (list + detail). */
export type EventView = ClubEvent & {
  organizer: ProfileBits | null;
  host: ProfileBits | null;
  attendance: Attendance[];
};

export type Topic = Tables<'discussion_topics'> & {
  proposer: ProfileBits | null;
  votes: { user_id: string }[];
};

export const CATEGORIES: EventCategory[] = ['weekly', 'monthly_table', 'trip', 'other'];

export const CATEGORY_META: Record<EventCategory, { label: string; icon: string }> = {
  weekly: { label: 'Weekly gathering', icon: 'celebration' },
  monthly_table: { label: 'Monthly Table', icon: 'restaurant' },
  trip: { label: 'Trip or activity', icon: 'hiking' },
  other: { label: 'Other', icon: 'event' },
};

export const RSVPS: RsvpState[] = ['attending', 'maybe', 'not_attending'];

export const RSVP_META: Record<RsvpState, { label: string; short: string; icon: string }> = {
  attending: { label: 'Going', short: 'Going', icon: 'check_circle' },
  maybe: { label: 'Maybe', short: 'Maybe', icon: 'help' },
  not_attending: { label: "Can't go", short: "Can't", icon: 'cancel' },
};

/** Open-ended events count as 4 hours (same rule as the database). */
export function eventEnd(e: Pick<ClubEvent, 'starts_at' | 'ends_at'>): Date {
  return e.ends_at ? new Date(e.ends_at) : new Date(Date.parse(e.starts_at) + 4 * 3_600_000);
}

export function isOver(e: Pick<ClubEvent, 'starts_at' | 'ends_at'>, now = Date.now()): boolean {
  return eventEnd(e).getTime() <= now;
}

export function rsvpCounts(attendance: Attendance[]): Record<RsvpState, number> {
  const counts = { attending: 0, maybe: 0, not_attending: 0 };
  for (const a of attendance) counts[a.rsvp]++;
  return counts;
}

/** e.g. "Wed 23 Dec · 19:00–22:00" (club time). */
export function formatEventWhen(e: Pick<ClubEvent, 'starts_at' | 'ends_at'>): string {
  const day = formatClubInstant(e.starts_at, { weekday: 'short', day: 'numeric', month: 'short' });
  const time = (iso: string) => formatClubInstant(iso, { hour: '2-digit', minute: '2-digit' });
  return `${day} · ${time(e.starts_at)}${e.ends_at ? '–' + time(e.ends_at) : ''}`;
}

/**
 * Prefilled "create event" link for the member's own Google Calendar. No OAuth:
 * Google opens its event editor and the member saves it.
 */
export function googleCalendarUrl(
  e: Pick<ClubEvent, 'title' | 'description' | 'location' | 'starts_at' | 'ends_at'>,
  appLink?: string,
): string {
  const stamp = (d: Date) =>
    d
      .toISOString()
      .replace(/[-:]/g, '')
      .replace(/\.\d{3}/, '');
  const details = [e.description, appLink].filter(Boolean).join('\n\n');
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: e.title,
    dates: `${stamp(new Date(e.starts_at))}/${stamp(eventEnd(e))}`,
    ctz: CLUB_TIME_ZONE,
  });
  if (details) params.set('details', details);
  if (e.location) params.set('location', e.location);
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

export function mapsUrl(location: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(location)}`;
}
