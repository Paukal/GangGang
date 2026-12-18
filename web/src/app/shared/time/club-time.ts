// Club calendar helpers. All club scheduling uses Europe/Vilnius local dates.
// Calendar dates are plain 'YYYY-MM-DD' strings; arithmetic is done in UTC so
// it is immune to the browser's own time zone and to DST transitions.

export const CLUB_TIME_ZONE = 'Europe/Vilnius';

/** Local calendar date ('YYYY-MM-DD') of an instant in the given zone. */
export function localDate(instant: Date = new Date(), timeZone = CLUB_TIME_ZONE): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instant);
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** ISO weekday 1 (Mon) … 7 (Sun) of a calendar date. */
export function isoWeekday(date: string): number {
  const d = toUtc(date).getUTCDay();
  return d === 0 ? 7 : d;
}

export function addDays(date: string, days: number): string {
  const d = toUtc(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Monday of the club-local week containing the instant. Weeks are keyed by this date. */
export function weekStart(instant: Date = new Date(), timeZone = CLUB_TIME_ZONE): string {
  const today = localDate(instant, timeZone);
  return addDays(today, 1 - isoWeekday(today));
}

/** ISO-8601 week number of the week starting on the given Monday. */
export function isoWeekNumber(monday: string): number {
  const thursday = toUtc(addDays(monday, 3));
  const yearStart = Date.UTC(thursday.getUTCFullYear(), 0, 1);
  return Math.floor((thursday.getTime() - yearStart) / 86_400_000 / 7) + 1;
}

/** e.g. "14 – 20 Dec 2026" or "28 Dec 2026 – 3 Jan 2027". */
export function formatWeekRange(monday: string, locale = 'en-GB'): string {
  const sunday = addDays(monday, 6);
  const fmt = (date: string, opts: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, { timeZone: 'UTC', ...opts }).format(toUtc(date));
  const sameYear = monday.slice(0, 4) === sunday.slice(0, 4);
  const sameMonth = sameYear && monday.slice(5, 7) === sunday.slice(5, 7);
  if (sameMonth)
    return `${fmt(monday, { day: 'numeric' })} – ${fmt(sunday, { day: 'numeric', month: 'short', year: 'numeric' })}`;
  if (sameYear)
    return `${fmt(monday, { day: 'numeric', month: 'short' })} – ${fmt(sunday, { day: 'numeric', month: 'short', year: 'numeric' })}`;
  return `${fmt(monday, { day: 'numeric', month: 'short', year: 'numeric' })} – ${fmt(sunday, { day: 'numeric', month: 'short', year: 'numeric' })}`;
}

function toUtc(date: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

/** Formats an instant (ISO string) in the club's time zone, e.g. "Tue 20:00". */
export function formatClubInstant(
  iso: string,
  opts: Intl.DateTimeFormatOptions = { weekday: 'short', hour: '2-digit', minute: '2-digit' },
  locale = 'en-GB',
): string {
  return new Intl.DateTimeFormat(locale, { timeZone: CLUB_TIME_ZONE, ...opts }).format(
    new Date(iso),
  );
}

/** Formats a calendar date ('YYYY-MM-DD'), e.g. "14 Dec". */
export function formatDate(
  date: string,
  opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' },
  locale = 'en-GB',
): string {
  return new Intl.DateTimeFormat(locale, { timeZone: 'UTC', ...opts }).format(toUtc(date));
}

/** Date ('YYYY-MM-DD') and wall-clock time ('HH:MM') of an instant in the club's zone. */
export function clubLocalParts(
  iso: string,
  timeZone = CLUB_TIME_ZONE,
): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    time: `${get('hour')}:${get('minute')}`,
  };
}

/**
 * The instant (ISO, UTC) of a club-local date and wall-clock time, DST-aware.
 * A time skipped by the spring-forward change resolves to the hour after.
 */
export function clubInstant(date: string, time: string, timeZone = CLUB_TIME_ZONE): string {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  // Offset of the zone at a given instant, in ms (e.g. +2h for Vilnius in winter).
  const offsetAt = (instant: number) => {
    const p = clubLocalParts(new Date(instant).toISOString(), timeZone);
    const [py, pmo, pd] = p.date.split('-').map(Number);
    const [ph, pmi] = p.time.split(':').map(Number);
    return Date.UTC(py, pmo - 1, pd, ph, pmi) - Math.floor(instant / 60_000) * 60_000;
  };
  let guess = wall - offsetAt(wall);
  guess = wall - offsetAt(guess);
  return new Date(guess).toISOString();
}
