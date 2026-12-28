// @vitest-environment node
import { Injector } from '@angular/core';
import { createClient } from '@supabase/supabase-js';
import { afterEach, expect, it, vi } from 'vitest';
import { SUPABASE } from '../../core/supabase';
import { EventsData } from './events.data';
import { isOver } from './events.model';

const now = '2026-12-22T12:00:00.000Z';
const fallback = '2026-12-22T08:00:00.000Z';
afterEach(() => vi.restoreAllMocks());

it('uses actual end times and a four-hour fallback on all lists before pagination', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(now));
  const requests: URLSearchParams[] = [];
  const db = createClient('https://events.test', 'test', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input) => {
        requests.push(new URL(String(input)).searchParams);
        return Response.json([]);
      },
    },
  });
  const injector = Injector.create({
    providers: [EventsData, { provide: SUPABASE, useValue: db }],
  });
  const data = injector.get(EventsData);
  const last = {
    id: '00000000-0000-4000-8000-0000000000a1',
    starts_at: '2026-12-22T07:00:00.000001+00:00',
  };
  try {
    await data.upcoming('club', 1);
    await data.thisWeek('club', '2026-12-21');
    await data.pinned('club');
    await data.past('club');
    await data.past('club', last, 2);
    for (const q of requests.slice(0, 3)) {
      expect(q.get('or')).toBe(`(ends_at.gt.${now},and(ends_at.is.null,starts_at.gt.${fallback}))`);
      expect(q.get('order')).toBe('starts_at.asc,id.asc');
    }
    const past = `ends_at.lte.${now},and(ends_at.is.null,starts_at.lte.${fallback})`;
    expect(requests[3].get('or')).toBe(`(${past})`);
    expect(requests[4].get('or')).toBe(
      `(and(or(${past}),or(starts_at.lt.${last.starts_at},and(starts_at.eq.${last.starts_at},id.lt.${last.id}))))`,
    );
    expect(requests[4].get('order')).toBe('starts_at.desc,id.desc');
    expect(requests[4].get('limit')).toBe('2');
    expect(isOver({ ...last, ends_at: '2026-12-22T14:00:00Z' })).toBe(false);
    expect(isOver({ starts_at: '2026-12-22T11:00:00Z', ends_at: now })).toBe(true);
    expect(isOver({ starts_at: fallback, ends_at: null })).toBe(true);
  } finally {
    injector.destroy();
  }
});
