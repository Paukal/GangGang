import { describe, expect, it } from 'vitest';
import {
  addDays,
  formatDateRange,
  formatUntil,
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

  it('formats turn ranges and "until" days', () => {
    expect(formatDateRange('2026-12-24', '2026-12-24')).toBe('24 Dec 2026');
    expect(formatDateRange('2026-12-21', '2026-12-23')).toBe('21 – 23 Dec 2026');
    expect(formatDateRange('2026-12-28', '2027-01-17')).toBe('28 Dec 2026 – 17 Jan 2027');
    expect(formatUntil('2026-12-22', '2026-12-22')).toBe('today');
    expect(formatUntil('2026-12-23', '2026-12-22')).toBe('tomorrow');
    expect(formatUntil('2026-12-24', '2026-12-22')).toBe('Thu');
    expect(formatUntil('2027-01-03', '2026-12-22')).toBe('3 Jan');
  });
});

describe('club-local instants', () => {
  it('round-trips winter and summer times', async () => {
    const { clubInstant, clubLocalParts } = await import('./club-time');
    expect(clubInstant('2026-12-23', '19:00')).toBe('2026-12-23T17:00:00.000Z');
    expect(clubInstant('2026-07-08', '19:00')).toBe('2026-07-08T16:00:00.000Z');
    expect(clubLocalParts('2026-12-23T17:00:00.000Z')).toEqual({
      date: '2026-12-23',
      time: '19:00',
    });
    expect(clubLocalParts('2026-07-08T16:00:00Z')).toEqual({ date: '2026-07-08', time: '19:00' });
  });

  it('handles the DST change days', async () => {
    const { clubInstant } = await import('./club-time');
    // 29 Mar 2026: 03:00 → 04:00 local. 02:30 is still winter time (UTC+2).
    expect(clubInstant('2026-03-29', '02:30')).toBe('2026-03-29T00:30:00.000Z');
    expect(clubInstant('2026-03-29', '05:00')).toBe('2026-03-29T02:00:00.000Z');
    // 25 Oct 2026: 04:00 → 03:00 local.
    expect(clubInstant('2026-10-25', '12:00')).toBe('2026-10-25T10:00:00.000Z');
  });
});
