// GangGang's service worker: Angular's worker (offline cache, updates, showing pushes,
// notification taps and buttons) plus:
// - the number on the app icon, which Angular's worker doesn't set. Each push carries the
//   person's unread count in notification.data.badge.
// - "Share → GangGang" from other apps (manifest share_target): the shared photos, videos and
//   text are kept in the 'gg-share' cache and the app opens /share to pick a chat.

// Registered before Angular's worker so it can answer the share POST itself.
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'POST' || url.origin !== self.location.origin) return;
  if (url.pathname !== '/share-target') return;
  event.stopImmediatePropagation();
  event.respondWith(saveShare(event.request));
});

async function saveShare(request) {
  try {
    const form = await request.formData();
    await caches.delete('gg-share');
    const cache = await caches.open('gg-share');
    const files = [];
    let i = 0;
    for (const file of form.getAll('media')) {
      if (!(file instanceof File) || !file.size) continue;
      if (!/^(image|video)\//.test(file.type) || files.length >= 2) continue;
      const key = `/__share/file-${i++}`;
      await cache.put(key, new Response(file, { headers: { 'Content-Type': file.type } }));
      files.push({ key, name: file.name || 'shared', type: file.type });
    }
    const meta = {
      title: String(form.get('title') ?? ''),
      text: String(form.get('text') ?? ''),
      url: String(form.get('url') ?? ''),
      files,
    };
    await cache.put('/__share/meta', new Response(JSON.stringify(meta)));
  } catch (e) {
    // Open the page anyway; it says there was nothing to share.
  }
  return Response.redirect('/share', 303);
}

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
