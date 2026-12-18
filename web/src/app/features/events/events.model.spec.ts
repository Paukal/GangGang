import { describe, expect, it } from 'vitest';
import { formatEventWhen, googleCalendarUrl, isOver, rsvpCounts } from './events.model';

describe('events model', () => {
  const event = {
    title: 'Bowling & pizza',
    description: 'Bring socks',
    location: 'Akropolis, Vilnius',
    starts_at: '2026-12-23T17:00:00Z',
    ends_at: '2026-12-23T20:00:00Z',
  };

  it('builds a prefilled Google Calendar link in UTC', () => {
    const url = new URL(googleCalendarUrl(event, 'https://app/events/1'));
    expect(url.origin + url.pathname).toBe('https://calendar.google.com/calendar/render');
    expect(url.searchParams.get('action')).toBe('TEMPLATE');
    expect(url.searchParams.get('text')).toBe('Bowling & pizza');
    expect(url.searchParams.get('dates')).toBe('20261223T170000Z/20261223T200000Z');
    expect(url.searchParams.get('location')).toBe('Akropolis, Vilnius');
    expect(url.searchParams.get('details')).toBe('Bring socks\n\nhttps://app/events/1');
    expect(url.searchParams.get('ctz')).toBe('Europe/Vilnius');
  });

  it('gives open-ended events four hours', () => {
    const url = new URL(
      googleCalendarUrl({ ...event, ends_at: null, description: '', location: '' }),
    );
    expect(url.searchParams.get('dates')).toBe('20261223T170000Z/20261223T210000Z');
    expect(url.searchParams.has('details')).toBe(false);
    expect(
      isOver({ starts_at: event.starts_at, ends_at: null }, Date.parse('2026-12-23T20:59:00Z')),
    ).toBe(false);
    expect(
      isOver({ starts_at: event.starts_at, ends_at: null }, Date.parse('2026-12-23T21:00:00Z')),
    ).toBe(true);
  });

  it('formats time in club time and counts RSVPs', () => {
    expect(formatEventWhen(event)).toBe('Wed 23 Dec · 19:00–22:00');
    expect(
      rsvpCounts([
        { user_id: 'a', rsvp: 'attending' },
        { user_id: 'b', rsvp: 'maybe' },
        { user_id: 'c', rsvp: 'attending' },
      ]),
    ).toEqual({ attending: 2, maybe: 1, not_attending: 0 });
  });
});
