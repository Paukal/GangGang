import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import type { AuthChangeEvent, Session } from '@supabase/supabase-js';
import { NEVER } from 'rxjs';
import { vi } from 'vitest';
import { ChatData } from '../features/chat/chat.data';
import { ChatService } from '../features/chat/chat.service';
import { NotificationService } from '../features/notifications/notification.service';
import { NotificationsData } from '../features/notifications/notifications.data';
import { NotificationsPage } from '../features/notifications/notifications.page';
import { AuthService } from './auth.service';
import { ClubService } from './club.service';
import { NotifyService } from './notify.service';
import { SUPABASE } from './supabase';

function session(user: string, id = user, issued = 1): Session {
  const claims = btoa(JSON.stringify({ session_id: id, iat: issued }));
  return { access_token: `header.${claims}.signature`, user: { id: user } } as Session;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup() {
  let onAuth: (event: AuthChangeEvent, next: Session | null) => void;
  const stored = deferred<{ data: { session: Session | null } }>();
  const publish = (next: Session | null, event?: AuthChangeEvent) =>
    onAuth(event ?? (next ? 'SIGNED_IN' : 'SIGNED_OUT'), next);
  const profiles = vi.fn(async (uid: string) => ({ data: { id: uid }, error: null }));
  const memberships = vi.fn(async (uid: string) => ({
    data:
      uid === 'alice'
        ? { user_id: uid, club_id: 'club', status: 'active', role: 'admin', clubs: { id: 'club' } }
        : null,
    error: null,
  }));
  const from = (table: string) => {
    let uid = '';
    const query = {
      select: () => query,
      update: () => query,
      eq: (_column: string, value: string) => {
        uid = value;
        return query;
      },
      order: () => query,
      limit: () => query,
      single: () => profiles(uid),
      maybeSingle: () => memberships(uid),
    };
    if (table !== 'profiles' && table !== 'club_members') throw new Error(table);
    return query;
  };
  const overview = vi.fn();
  const data = { list: vi.fn(), markAllRead: vi.fn().mockResolvedValue(undefined) };
  const notifications = { version: () => 0, clearUnread: vi.fn() };
  TestBed.configureTestingModule({
    providers: [
      {
        provide: SUPABASE,
        useValue: {
          auth: {
            onAuthStateChange: (listener: typeof onAuth) => (onAuth = listener),
            getSession: () => stored.promise,
            signOut: () => {
              publish(null);
              return Promise.resolve({ error: null });
            },
          },
          from,
        },
      },
      { provide: ChatData, useValue: { overview, clubChanges: () => NEVER } },
      { provide: NotificationsData, useValue: data },
      { provide: NotificationService, useValue: notifications },
      { provide: NotifyService, useValue: {} },
      { provide: Router, useValue: {} },
    ],
  });
  const auth = TestBed.inject(AuthService);
  stored.resolve({ data: { session: null } });
  return { auth, publish, profiles, memberships, overview, data, notifications };
}

it('keeps new auth events over delayed hydration and preserves token refreshes', async () => {
  const { auth, publish } = setup();
  publish(session('alice'));
  await auth.ready;
  expect(auth.user()?.id).toBe('alice');
  const generation = auth.generation();
  publish(session('alice', 'alice', 2), 'TOKEN_REFRESHED');
  expect(auth.generation()).toBe(generation);
  expect(auth.reloadRequired()).toBe(false);
  publish(session('alice', 'another-session'));
  expect(auth.generation()).toBe(generation + 1);
  expect(auth.reloadRequired()).toBe(true);
});

it('lets local sign-out complete its next navigation and reloads after sign-out in another tab', async () => {
  const { auth, publish } = setup();
  publish(session('alice'));
  await auth.ready;
  const generation = auth.generation();
  await auth.signOut('local');
  expect(auth.user()).toBeNull();
  expect(auth.generation()).toBe(generation + 1);
  expect(auth.reloadRequired()).toBe(false);
  publish(session('alice', 'another-session'));
  publish(null);
  expect(auth.reloadRequired()).toBe(true);
});

it.each(['returning an admin profile', 'rejecting with an old error'])(
  'keeps the uninvited account isolated when the previous load finishes by %s',
  async (finish) => {
    const { auth, publish, profiles } = setup();
    const club = TestBed.inject(ClubService);
    const old = deferred<Awaited<ReturnType<typeof profiles>>>();
    profiles.mockReturnValueOnce(old.promise);
    publish(session('alice'));
    await auth.ready;
    const first = club.ensureLoaded();
    await Promise.resolve();
    publish(session('bob'));
    await club.ensureLoaded();
    expect(club.profile()?.id).toBe('bob');
    expect(club.hasAccess()).toBe(false);
    expect(club.isAdmin()).toBe(false);
    if (finish.startsWith('returning')) old.resolve({ data: { id: 'alice' }, error: null });
    else old.reject(new Error('old network failure'));
    await first;
    await club.ensureLoaded();
    expect(profiles).toHaveBeenCalledTimes(2);
    expect(club.profile()?.id).toBe('bob');
    expect(club.hasAccess()).toBe(false);
    expect(club.isAdmin()).toBe(false);
  },
);

it('rejects a delayed profile save and chat overview when the same account signs in again', async () => {
  const { publish, profiles, overview } = setup();
  const club = TestBed.inject(ClubService);
  const chat = TestBed.inject(ChatService);
  publish(session('alice'));
  await club.ensureLoaded();
  const oldProfile = deferred<Awaited<ReturnType<typeof profiles>>>();
  const oldChat = deferred<unknown[]>();
  profiles.mockReturnValueOnce(oldProfile.promise);
  overview.mockReturnValueOnce(oldChat.promise);
  const save = club.updateProfile({ first_name: 'Old name' });
  const refresh = chat.refresh();
  publish(session('bob'));
  publish(session('alice', 'new-alice'));
  expect(club.profile()).toBeNull();
  expect(club.hasAccess()).toBe(false);
  await club.ensureLoaded();
  overview.mockResolvedValueOnce([]);
  await chat.refresh();
  oldProfile.resolve({ data: { id: 'old profile' }, error: null });
  oldChat.resolve([{ id: 'old chat' }]);
  await Promise.all([save, refresh]);
  expect(club.profile()?.id).toBe('alice');
  expect(chat.channels()).toEqual([]);
});

it('fences the open inbox and skips an acknowledgement after changing accounts', async () => {
  const { publish, data, notifications } = setup();
  const delayed = deferred<unknown[]>();
  data.list.mockReturnValueOnce(delayed.promise);
  publish(session('alice'));
  const page = TestBed.runInInjectionContext(() => new NotificationsPage());
  const load = page.load();
  expect(data.list).toHaveBeenCalledExactlyOnceWith('alice');
  publish(session('bob'));
  delayed.resolve([{ id: 'old notification', user_id: 'alice', read_at: null }]);
  await load;
  expect(page['items']()).toBeNull();
  expect(data.markAllRead).not.toHaveBeenCalled();
  expect(notifications.clearUnread).not.toHaveBeenCalled();
  data.list.mockResolvedValueOnce([{ id: 'new notification', user_id: 'bob', read_at: null }]);
  const bobPage = TestBed.runInInjectionContext(() => new NotificationsPage());
  await bobPage.load();
  expect(data.markAllRead).toHaveBeenCalledExactlyOnceWith('bob');
});
