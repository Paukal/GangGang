import type { Enums, Tables } from '../../data/database.types';

export type Week = Tables<'weeks'>;
export type AvailabilityRow = Tables<'weekly_availability'>;
export type MoodRow = Tables<'weekly_moods'>;
export type AvailabilityState = Enums<'availability_state'>;

export const DAYS = [1, 2, 3, 4, 5, 6, 7] as const;
export const DAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const DAY_LONG = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
];

export const STATES: AvailabilityState[] = ['available', 'maybe', 'unavailable'];
export const STATE_META: Record<AvailabilityState, { icon: string; label: string }> = {
  available: { icon: 'check_circle', label: 'Available' },
  maybe: { icon: 'help', label: 'Maybe' },
  unavailable: { icon: 'cancel', label: 'Unavailable' },
};

export const MOODS = [
  { score: 1, emoji: '😞', label: 'Rough' },
  { score: 2, emoji: '😕', label: 'Meh' },
  { score: 3, emoji: '😐', label: 'Okay' },
  { score: 4, emoji: '🙂', label: 'Good' },
  { score: 5, emoji: '😄', label: 'Great' },
] as const;

export function moodEmoji(score: number | null | undefined): string {
  if (score == null) return '–';
  return MOODS[Math.min(4, Math.max(0, Math.round(score) - 1))].emoji;
}

export interface WeekSummary {
  week_id: string;
  member_count: number;
  submitted_count: number;
  days: { day: number; available: number; maybe: number; unavailable: number }[];
  top_days: number[];
  missing: { user_id: string; first_name: string; last_name: string; nickname?: string | null }[];
  mood: { count: number; average: number | null; distribution: Record<string, number> };
}

export type DayDraft = Record<number, AvailabilityState | null>;

export interface MoodDraft {
  score: number | null;
  comment: string;
  visible: boolean;
}

export type WeekPhase = 'upcoming' | 'open' | 'closed';

export function weekPhase(week: Week, now = Date.now()): WeekPhase {
  if (now < Date.parse(week.opens_at)) return 'upcoming';
  if (now >= Date.parse(week.closes_at)) return 'closed';
  return 'open';
}
