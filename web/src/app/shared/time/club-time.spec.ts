import { describe, expect, it } from 'vitest';
import {
  addDays,
  formatWeekRange,
  isoWeekNumber,
  isoWeekday,
  localDate,
  weekStart,
} from './club-time';

describe('club-time', () => {
  it('uses Vilnius local date, not UTC', () => {
    // 22:30 UTC on Sunday is already Monday 00:30 in Vilnius (UTC+2 in winter).
    expect(localDate(new Date('2026-12-20T22:30:00Z'))).toBe('2026-12-21');
    expect(weekStart(new Date('2026-12-20T22:30:00Z'))).toBe('2026-12-21');
    expect(weekStart(new Date('2026-12-20T21:30:00Z'))).toBe('2026-12-14');
  });

  it('handles the summer offset (UTC+3)', () => {
    expect(localDate(new Date('2026-07-05T21:30:00Z'))).toBe('2026-07-06');
  });

  it('handles DST transitions', () => {
    // DST starts Sun 29 Mar 2026 03:00 local; ends Sun 25 Oct 2026 04:00 local.
    expect(weekStart(new Date('2026-03-29T12:00:00Z'))).toBe('2026-03-23');
    expect(weekStart(new Date('2026-03-29T21:00:00Z'))).toBe('2026-03-30');
    expect(weekStart(new Date('2026-10-25T21:59:00Z'))).toBe('2026-10-19');
    expect(weekStart(new Date('2026-10-25T22:00:00Z'))).toBe('2026-10-26');
  });

  it('computes weekdays and adds days across months/years', () => {
    expect(isoWeekday('2026-12-21')).toBe(1);
    expect(isoWeekday('2026-12-27')).toBe(7);
    expect(addDays('2026-12-28', 6)).toBe('2027-01-03');
    expect(addDays('2026-03-30', -7)).toBe('2026-03-23');
  });

  it('computes ISO week numbers', () => {
    expect(isoWeekNumber('2026-12-14')).toBe(51);
    expect(isoWeekNumber('2026-12-28')).toBe(53);
    expect(isoWeekNumber('2027-01-04')).toBe(1);
  });

  it('formats week ranges', () => {
    expect(formatWeekRange('2026-12-14')).toBe('14 – 20 Dec 2026');
    expect(formatWeekRange('2026-11-30')).toBe('30 Nov – 6 Dec 2026');
    expect(formatWeekRange('2026-12-28')).toBe('28 Dec 2026 – 3 Jan 2027');
  });
});
