// The same IndexedDB as ChatKeyStore. A service worker cannot read the page's
// localStorage. Mirror only account ID and expiry, never a bearer/refresh token.
export interface PreviewSession {
  user: string;
  expires: number;
}

export const previewSession = ['push-preview-session'];
export const previewEnabled = (user: string) => ['push-preview', user];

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
    return () => enabled.result === true;
  });
}

export function rememberPreviewSession(session: PreviewSession | null) {
  return previewStorage('readwrite', (store) => {
    if (session) store.put(session, previewSession);
    else store.delete(previewSession);
    return () => {};
  });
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
