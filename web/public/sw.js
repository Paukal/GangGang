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

// A push reached this phone: quietly tell the server ("phone connected"), at most every 2 minutes.
// Nothing extra is shown; this rides on notifications the person gets anyway.
let lastReach = 0;
self.addEventListener('push', (event) => {
  let url = null;
  try {
    url = event.data ? event.data.json()?.notification?.data?.reach : null;
  } catch {
    return;
  }
  if (typeof url !== 'string' || !/^https?:\/\//.test(url)) return;
  if (Date.now() - lastReach < 2 * 60_000) return;
  lastReach = Date.now();
  event.waitUntil(fetch(url, { method: 'POST' }).catch(() => {}));
});

// Silent check-in (every 30 min, Android only): browsers require a notification for every push,
// so show a silent one, report "phone connected", and close it once the push is handled. Nothing
// sounds or buzzes, and it isn't in the app's Notifications. Any leftover one is closed by the
// next push.
const CHECKIN_TAG = 'gg-checkin';
async function closeCheckins() {
  const list = await self.registration.getNotifications({ tag: CHECKIN_TAG });
  for (const n of list) n.close();
}
self.addEventListener('push', (event) => {
  let checkin = null;
  try {
    checkin = event.data ? event.data.json()?.checkin : null;
  } catch {
    return;
  }
  if (!checkin) {
    event.waitUntil(closeCheckins().catch(() => {}));
    return;
  }
  const url = typeof checkin.reach === 'string' && /^https?:\/\//.test(checkin.reach) ? checkin.reach : null;
  event.waitUntil(
    (async () => {
      await self.registration.showNotification('GangGang', {
        tag: CHECKIN_TAG,
        silent: true,
        renotify: false,
        icon: '/icons/icon-192x192.png',
        badge: '/icons/badge-96.png',
        data: { onActionClick: { default: { operation: 'navigateLastFocusedOrOpen', url: '/' } } },
      });
      if (url) await fetch(url, { method: 'POST' }).catch(() => {});
    })(),
  );
  // Closed just after the push is handled (the browser checks a notification was shown).
  setTimeout(() => void closeCheckins().catch(() => {}), 800);
});

// Chats: each has one notification (tag "chat:<id>"). With 3 or more chats waiting, they're
// merged into one "N new messages in K chats" notification. The app removes a chat from it
// when you read the chat (shared/push/chat-notifications.ts, which uses the same wording).
self.addEventListener('push', (event) => {
  let chat = null;
  try {
    const payload = event.data?.json();
    if (payload?.preview && self.GangGangPreview?.readPreview) return;
    chat = payload?.notification?.data?.chat;
  } catch {
    return;
  }
  if (!chat) return;
  // Angular's worker shows the notification itself; give it a moment.
  event.waitUntil(
    new Promise((resolve) => setTimeout(resolve, 500)).then(mergeChats).catch(() => {}),
  );
});

async function mergeChats() {
  const all = await self.registration.getNotifications();
  const summary = all.find((n) => n.tag === 'chat-summary');
  const chats = { ...(summary?.data?.chats ?? {}) };
  const singles = all.filter((n) => n.tag?.startsWith('chat:') && n.data?.chat);
  // Keep each chat's "swiped away" link so dismissing the summary marks them all read.
  for (const n of singles) chats[n.tag] = { ...n.data.chat, dismiss: n.data.dismiss ?? null };
  const list = Object.values(chats);
  if (list.length < 3) return;
  for (const n of singles) {
    closing.add(n.tag);
    n.close();
  }
  const total = list.reduce((s, c) => s + (c.count || 1), 0);
  const count = total >= 100 ? '99+' : String(total);
  await self.registration.showNotification(
    `${count} new ${total === 1 ? 'message' : 'messages'} in ${list.length} chats`,
    {
      tag: 'chat-summary',
      // One line per chat; the down arrow on Android shows them all.
      body: list
        .map(
          (c) =>
            `${c.label} (${c.count >= 100 ? '99+' : c.count})${c.latest ? ': ' + c.latest : ''}`,
        )
        .join('\n'),
      icon: '/icons/icon-192x192.png',
      badge: '/icons/badge-96.png',
      // The message that just came in already buzzed.
      silent: true,
      data: {
        chats,
        onActionClick: { default: { operation: 'navigateLastFocusedOrOpen', url: '/chat' } },
      },
    },
  );
}

// Swiped away (or "Clear all"): mark it read in the app. Each push carries a one-time link for
// that (data.dismiss); the chat summary carries one per chat. Notifications we close ourselves
// (merging into the summary) are skipped.
const closing = new Set();
self.addEventListener('notificationclose', (event) => {
  const n = event.notification;
  if (closing.delete(n.tag)) return;
  const links = [
    n.data?.dismiss,
    ...Object.values(n.data?.chats ?? {}).map((c) => c?.dismiss),
  ].filter((u) => typeof u === 'string' && /^https?:\/\//.test(u));
  if (!links.length) return;
  event.waitUntil(Promise.all(links.map((u) => fetch(u, { method: 'POST' }).catch(() => {}))));
});

// A preview token is outside notification.data and never reaches the displayed
// notification. Badges, reach, check-ins and dismissals above still work.
// Register before Angular's push handler to show just one notification.
try {
  importScripts('./push-preview.js');
} catch {
  // A stale or incomplete deployment can still display generic notifications.
}
const showing = new Map();
self.addEventListener('push', (event) => {
  let payload;
  try {
    payload = event.data?.json();
  } catch {
    return;
  }
  const note = payload?.notification;
  if (!note?.tag) return;
  showing.delete(note.tag);
  if (!payload.preview || !self.GangGangPreview?.readPreview) return;
  event.stopImmediatePropagation();
  const ticket = {};
  showing.set(note.tag, ticket);
  event.waitUntil((async () => {
    try {
      const { title, ...options } = note;
      const snippet = await Promise.race([
        self.GangGangPreview.readPreview(payload.preview),
        new Promise((resolve) => setTimeout(() => resolve(null), 3000)),
      ]);
      if (showing.get(note.tag) !== ticket) return;
      const body = snippet && self.GangGangPreview.previewBody?.(options.body, snippet);
      if (body) {
        // Leave the stored summary data generic, including the latest line.
        options.body = body;
        options.data = { ...options.data, previewOwner: payload.preview.user };
      }
      await self.registration.showNotification(title, options);
      if (body && !(await self.GangGangPreview.previewStillAllowed(payload.preview.user))) {
        const visible = await self.registration.getNotifications({ tag: note.tag });
        for (const n of visible) {
          if (showing.get(note.tag) === ticket && n.data?.previewOwner === payload.preview.user) n.close();
        }
      }
      if (options.data?.chat) await mergeChats().catch(() => {});
    } finally {
      if (showing.get(note.tag) === ticket) showing.delete(note.tag);
    }
  })());
});

importScripts('./ngsw-worker.js');
