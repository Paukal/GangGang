import { TestBed } from '@angular/core/testing';
import type { Session } from '@supabase/supabase-js';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, vi } from 'vitest';
import { AuthService } from './auth.service';
import { activePushSession, rememberPreviewSession } from './preview-settings';
import { SUPABASE } from './supabase';

function session(user: string, id: string): Session {
  const claims = btoa(JSON.stringify({ session_id: id })).replace(/=+$/, '');
  return {
    user: { id: user },
    access_token: `header.${claims}.signature`,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
  } as Session;
}

async function setup() {
  vi.stubGlobal('indexedDB', new IDBFactory());
  const getSession = vi.fn().mockResolvedValue({ data: { session: session('alice', 'current') } });
  TestBed.configureTestingModule({
    providers: [
      { provide: SUPABASE, useValue: { auth: { getSession, onAuthStateChange: vi.fn() } } },
    ],
  });
  const auth = TestBed.inject(AuthService);
  await auth.ready;
  return { auth, getSession };
}

afterEach(() => vi.unstubAllGlobals());

it.each([false, true])('restores a missing or legacy worker mirror (%s)', async (legacy) => {
  const { auth } = await setup();
  if (legacy) await rememberPreviewSession({ user: 'alice', expires: Date.now() + 60_000 });
  expect(await activePushSession('alice')).toBeNull();
  expect(await auth.ensurePushSession()).toBe(true);
  expect(await activePushSession('alice')).toBe('current');
});

it('cannot recover push from a stale tab after its stored auth session is gone', async () => {
  const { auth, getSession } = await setup();
  getSession.mockResolvedValue({ data: { session: null } });
  expect(await auth.ensurePushSession()).toBe(false);
  expect(await activePushSession('alice')).toBeNull();
});

it('never overwrites another session or reopens retired worker state during repair', async () => {
  const { auth } = await setup();
  await rememberPreviewSession({ user: 'alice', expires: Date.now() + 60_000, id: 'later' });
  expect(await auth.ensurePushSession()).toBe(false);
  expect(await activePushSession('alice')).toBe('later');
  await rememberPreviewSession(null, 'later');
  await rememberPreviewSession(null, 'current');
  expect(await auth.ensurePushSession()).toBe(false);
  expect(await activePushSession('alice')).toBeNull();
});
