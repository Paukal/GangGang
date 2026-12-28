import type { Enums, Tables } from '../../data/database.types';
import { CLUB_TIME_ZONE, formatClubInstant } from '../../shared/time/club-time';

export type EventCategory = Enums<'event_category'>;
export type RsvpState = Enums<'rsvp_state'>;
// Internal SQL helpers that take an event row show up as "computed fields" in the
// generated types; members can't call them, so they're not part of an event.
export type ClubEvent = Omit<
  Tables<'events'>,
  'attendance_lock_at' | 'can_manage_event' | 'event_audience' | 'event_end' | 'format_event_when'
>;

export type ProfileBits = Pick<
  Tables<'profiles'>,
  'first_name' | 'last_name' | 'nickname' | 'email' | 'avatar_path' | 'avatar_url'
>;

export interface Attendance {
  user_id: string;
  rsvp: RsvpState;
}

export interface CheckIn {
  user_id: string;
  source: string;
}

/** Event with organizer, RSVPs and who checked in (list + detail). */
export type EventView = ClubEvent & {
  organizer: ProfileBits | null;
  attendance: Attendance[];
  checkins: CheckIn[];
  /** How many photos the event has ([{ count }]). */
  photos?: { count: number }[];
};

/** Categories offered when creating events ('monthly_table' is retired). */
export const CATEGORIES: EventCategory[] = ['weekly', 'tournament', 'trip', 'other'];

export const CATEGORY_META: Record<EventCategory, { label: string; icon: string }> = {
  weekly: { label: 'Weekly meet', icon: 'celebration' },
  monthly_table: { label: 'Other', icon: 'event' },
  trip: { label: 'Trip or activity', icon: 'hiking' },
  tournament: { label: 'Tournament or competition', icon: 'emoji_events' },
  other: { label: 'Other', icon: 'event' },
};

export const RSVPS: RsvpState[] = ['attending', 'maybe', 'not_attending'];

export const RSVP_META: Record<RsvpState, { label: string; short: string; icon: string }> = {
  attending: { label: 'Going', short: 'Going', icon: 'check_circle' },
  maybe: { label: 'Maybe', short: 'Maybe', icon: 'help' },
  not_attending: { label: "Can't go", short: "Can't", icon: 'cancel' },
};

/** Open-ended events count as 4 hours (same rule as the database). */
export const DEFAULT_EVENT_DURATION_MS = 4 * 3_600_000;

export function eventEnd(e: Pick<ClubEvent, 'starts_at' | 'ends_at'>): Date {
  return e.ends_at
    ? new Date(e.ends_at)
    : new Date(Date.parse(e.starts_at) + DEFAULT_EVENT_DURATION_MS);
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

/** The list of who came is final (confirmed by the organizer, or locked after 48 h). */
export function attendanceFinal(
  e: Pick<ClubEvent, 'attendance_confirmed_at' | 'attendance_settled_at'>,
): boolean {
  return !!(e.attendance_confirmed_at || e.attendance_settled_at);
}

/** "I'm here" works from 1 h before the start until 1 h after the end (same rule as the database). */
export function checkInOpen(e: ClubEvent, now = Date.now()): boolean {
  return (
    e.status === 'scheduled' &&
    !attendanceFinal(e) &&
    now >= Date.parse(e.starts_at) - 3_600_000 &&
    now <= eventEnd(e).getTime() + 3_600_000
  );
}

/** The organizer can say who came once the event has started, until the list locks. */
export function canConfirmAttendance(e: ClubEvent, now = Date.now()): boolean {
  return (
    e.status === 'scheduled' &&
    !attendanceFinal(e) &&
    now >= Date.parse(e.starts_at) &&
    now < eventEnd(e).getTime() + 48 * 3_600_000
  );
}
