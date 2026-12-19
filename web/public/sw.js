// GangGang's service worker: Angular's worker (offline cache, updates, showing pushes,
// notification taps and buttons) plus the number on the app icon, which Angular's worker
// doesn't set. Each push carries the person's unread count in notification.data.badge.
importScripts('./ngsw-worker.js');

self.addEventListener('push', (event) => {
  let count = null;
  try {
    count = event.data ? event.data.json()?.notification?.data?.badge : null;
  } catch {
    return;
  }
  if (typeof count !== 'number' || !self.navigator.setAppBadge) return;
  const done = count > 0 ? self.navigator.setAppBadge(count) : self.navigator.clearAppBadge();
  event.waitUntil(done.catch(() => {}));
});
