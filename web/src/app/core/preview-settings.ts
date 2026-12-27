// The same IndexedDB as ChatKeyStore. A service worker cannot read the page's
// localStorage. Mirror only account ID, session ID and expiry, never a bearer or refresh token.
export interface PreviewSession {
  user: string;
  expires: number;
  id?: string;
}

export const previewSession = ['push-preview-session'];
export const previewEnabled = (user: string) => ['push-preview', user];

export const pushPausedKey = (user: string) => ['push-paused', user];

// An absent choice is the default. Corrupt stored values must never reveal text.
export function showPreviewText(choice: unknown): boolean {
  return choice === undefined || choice === true;
}

export async function previewStorage<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => () => T,
): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('gg-chat-keys', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('keys');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('keys', mode);
      const get = run(tx.objectStore('keys'));
      tx.oncomplete = () => resolve(get());
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export function previewPreference(user: string, value?: boolean): Promise<boolean> {
  return previewStorage('readwrite', (store) => {
    const key = previewEnabled(user);
    if (value !== undefined) store.put(value, key);
    const enabled = store.get(key);
    return () => showPreviewText(enabled.result);
  });
}

// 8.6 stored this device-wide choice in localStorage. Mirror it into the
// worker's per-account store before publishing any signed-in session.
function legacyPushOff(): boolean {
  try {
    return localStorage.getItem('gg-push-off') === '1';
  } catch {
    return false;
  }
}

// Turning push off is separate from choosing to hide message text. Remember
// the former so automatic subscription repair respects a deliberate shutdown.
export function pushPaused(user: string, value?: boolean): Promise<boolean> {
  const inherited = legacyPushOff();
  if (value === false && inherited) localStorage.removeItem('gg-push-off');
  return previewStorage(value === undefined && !inherited ? 'readonly' : 'readwrite', (store) => {
    const key = pushPausedKey(user);
    if (value === true || (value === undefined && inherited)) store.put(true, key);
    if (value === false) store.delete(key);
    const paused = store.get(key);
    return () => paused.result !== undefined;
  });
}

export function rememberPreviewSession(
  session: PreviewSession | null,
  ended?: string,
  repairing = false,
) {
  return previewStorage('readwrite', (store) => {
    if (session && legacyPushOff()) store.put(true, pushPausedKey(session.user));
    if (ended) store.put(true, ['push-ended-session', ended]);
    const current = store.get(previewSession);
    current.onsuccess = () => {
      if (!session) {
        if (!ended || current.result?.id === ended) store.delete(previewSession);
        return;
      }
      const saved: PreviewSession | undefined = current.result;
      if (
        repairing &&
        saved &&
        (saved.user !== session.user || (saved.id && saved.id !== session.id))
      )
        return;
      const blocked = store.get(['push-ended-session', session.id ?? '']);
      blocked.onsuccess = () => {
        if (!blocked.result) store.put(session, previewSession);
      };
    };
    return () => {};
  });
}

/** Remove worker access even if a full store cannot record a session revocation. */
export async function retirePushSession(id?: string): Promise<boolean> {
  try {
    await rememberPreviewSession(null, id);
    return true;
  } catch {
    try {
      await previewStorage('readwrite', (store) => {
        const current = store.get(previewSession);
        current.onsuccess = () => {
          // A different sign-in may have installed its own worker state.
          if (!id || current.result?.id === id) store.delete(previewSession);
        };
        return () => {};
      });
      return true;
    } catch {
      return false;
    }
  }
}

/** Drop already displayed message text when the owner leaves this device. */
export async function closeOtherPreviews(keep?: string): Promise<void> {
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    if (!registration?.getNotifications) return;
    for (const note of await registration.getNotifications()) {
      if (note.data?.previewOwner && note.data.previewOwner !== keep) note.close();
    }
  } catch {
    // Showing or clearing notifications must never block sign-out.
  }
}

/** Generic notifications may still arrive while the browser is closed and its session expires. */
export async function activePushSession(user: string): Promise<string | null> {
  if (typeof user !== 'string' || !user) return null;
  try {
    return await previewStorage('readonly', (store) => {
      const current = store.get(previewSession);
      const paused = store.get(pushPausedKey(user));
      return () => {
        const session: PreviewSession | undefined = current.result;
        return session?.user === user && paused.result === undefined ? (session.id ?? null) : null;
      };
    });
  } catch {
    // When browser storage is unavailable, the worker cannot confirm an owner.
    return null;
  }
}

/** Close notifications that belong to a prior sign-in, including older untagged alerts. */
export async function closeOtherNotifications(sessionId?: string): Promise<void> {
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    if (registration?.getNotifications) {
      for (const note of await registration.getNotifications()) {
        if (!sessionId || note.data?.pushSession !== sessionId) note.close();
      }
    }
    await navigator.clearAppBadge?.();
  } catch {
    // Notification APIs may be unavailable.
  }
}

export function retiredPushEndpoints(user: string): Promise<string[]> {
  return previewStorage('readonly', (store) => {
    const request = store.getAllKeys(
      IDBKeyRange.bound(['push-retired', user], ['push-retired', user, []]),
    );
    return () => (request.result as string[][]).map((key) => key[2]);
  });
}

export function markPushEndpointRetired(user: string, endpoint: string, retired = true) {
  return previewStorage('readwrite', (store) => {
    const key = ['push-retired', user, endpoint];
    if (retired) store.put(true, key);
    else store.delete(key);
    return () => {};
  });
}
