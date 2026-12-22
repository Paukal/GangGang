// GangGang's service worker adds notification handling and sharing to Angular's
// offline cache and update handling.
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

// Handle both ordinary and encrypted alerts before Angular can display them.
try {
  importScripts('./push-preview.js');
} catch {
  // A missing bundle cannot establish who owns this browser's notifications.
}

const CHECKIN_TAG = 'gg-checkin';
const showing = new Map();
const closing = new Set();
let lastReach = { session: null, at: 0 };

function pushSession(owner) {
  return self.GangGangPreview?.activePushSession?.(owner) ?? Promise.resolve(null);
}

async function stillOwned(owner, session) {
  return !!session && (await pushSession(owner)) === session;
}

function closeNotification(note) {
  if (note.data?.pushDisplay) {
    closing.add(note.data.pushDisplay);
    setTimeout(() => closing.delete(note.data.pushDisplay), 2000);
  }
  note.close();
}

async function showOwned(owner, session, title, options) {
  if (!(await stillOwned(owner, session))) return;
  await self.registration.showNotification(title, {
    ...options,
    data: { ...options.data, pushOwner: owner, pushSession: session, pushDisplay: crypto.randomUUID() },
  });
  // An account change while showNotification was pending can leave a late alert.
  if (!(await stillOwned(owner, session))) {
    for (const note of await self.registration.getNotifications({ tag: options.tag })) {
      if (note.data?.pushOwner === owner && note.data?.pushSession === session)
        closeNotification(note);
    }
  }
}

async function postAction(url, owner, session) {
  if (typeof url !== 'string' || !/^https?:\/\//.test(url)) return;
  if (await stillOwned(owner, session)) await fetch(url, { method: 'POST' }).catch(() => {});
}

async function closeCheckins() {
  for (const note of await self.registration.getNotifications({ tag: CHECKIN_TAG }))
    closeNotification(note);
}

self.addEventListener('push', (event) => {
  event.stopImmediatePropagation();
  event.waitUntil(handlePush(event).catch(() => {}));
});

async function handlePush(event) {
  const payload = event.data?.json();
  const owner = payload?.owner;
  if (typeof owner !== 'string' || !owner) return;
  const session = await pushSession(owner);
  if (!session) return;
  if (payload.checkin) {
    await showOwned(owner, session, 'GangGang', {
      tag: CHECKIN_TAG,
      silent: true,
      renotify: false,
      icon: '/icons/icon-192x192.png',
      badge: '/icons/badge-96.png',
      data: { onActionClick: { default: { operation: 'navigateLastFocusedOrOpen', url: '/' } } },
    });
    await postAction(payload.checkin.reach, owner, session);
    // Keep the worker alive until the browser has seen the required notification.
    await new Promise((resolve) => setTimeout(resolve, 800));
    await closeCheckins();
    return;
  }

  const note = payload.notification;
  if (!note?.tag || typeof note.title !== 'string') return;
  const tag = session + ':' + note.tag;
  const ticket = {};
  showing.set(tag, ticket);
  try {
    const { title, ...options } = note;
    if (payload.preview?.user === owner && self.GangGangPreview?.readPreview) {
      const snippet = await Promise.race([
        self.GangGangPreview.readPreview(payload.preview),
        new Promise((resolve) => setTimeout(() => resolve(null), 3000)),
      ]);
      const body = snippet && self.GangGangPreview.previewBody?.(options.body, snippet);
      if (body && (await self.GangGangPreview.previewStillAllowed(owner))) {
        options.body = body;
        options.data = { ...options.data, previewOwner: owner };
      }
    }
    if (showing.get(tag) !== ticket || !(await stillOwned(owner, session))) return;
    await showOwned(owner, session, title, options);
    if (options.data?.previewOwner && !(await self.GangGangPreview.previewStillAllowed(owner))) {
      for (const n of await self.registration.getNotifications({ tag: note.tag })) {
        if (showing.get(tag) === ticket && n.data?.pushSession === session) closeNotification(n);
      }
    }
    const { badge, reach, forceReach, chat } = options.data ?? {};
    if (!(await stillOwned(owner, session))) return;
    if (typeof badge === 'number' && self.navigator.setAppBadge) {
      const done = badge > 0 ? self.navigator.setAppBadge(badge) : self.navigator.clearAppBadge();
      await done.catch(() => {});
      if (!(await stillOwned(owner, session))) await self.navigator.clearAppBadge().catch(() => {});
    }
    // Lock-screen tests measure each arrival, including consecutive tests.
    if (forceReach === true || lastReach.session !== session || Date.now() - lastReach.at >= 120_000) {
      lastReach = { session, at: Date.now() };
      await postAction(reach, owner, session);
    }
    await closeCheckins().catch(() => {});
    if (chat) await mergeChats(owner, session).catch(() => {});
  } finally {
    if (showing.get(tag) === ticket) showing.delete(tag);
  }
}

// Combine chat alerts only when they were all issued for the current sign-in.
async function mergeChats(owner, session) {
  const belongs = (n) => n.data?.pushOwner === owner && n.data?.pushSession === session;
  const all = await self.registration.getNotifications();
  const summary = all.find((n) => n.tag === 'chat-summary' && belongs(n));
  const chats = { ...(summary?.data?.chats ?? {}) };
  const singles = all.filter((n) => n.tag?.startsWith('chat:') && n.data?.chat && belongs(n));
  // Keep each chat's "swiped away" link so dismissing the summary marks them all read.
  for (const n of singles) chats[n.tag] = { ...n.data.chat, dismiss: n.data.dismiss ?? null };
  const list = Object.values(chats);
  if (list.length < 3 || !(await stillOwned(owner, session))) return;
  for (const n of singles) {
    closeNotification(n);
  }
  const total = list.reduce((s, c) => s + (c.count || 1), 0);
  const count = total >= 100 ? '99+' : String(total);
  await showOwned(
    owner,
    session,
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

self.addEventListener('notificationclose', (event) => {
  event.stopImmediatePropagation();
  const note = event.notification;
  if (closing.delete(note.data?.pushDisplay)) return;
  const { pushOwner: owner, pushSession: session, dismiss, chats } = note.data ?? {};
  const links = [dismiss, ...Object.values(chats ?? {}).map((c) => c?.dismiss)];
  event.waitUntil(Promise.all(links.map((url) => postAction(url, owner, session))));
});

self.addEventListener('notificationclick', (event) => {
  event.stopImmediatePropagation();
  const note = event.notification;
  closeNotification(note);
  event.waitUntil(handleClick(note, event.action).catch(() => {}));
});

async function handleClick(note, action) {
  const { pushOwner: owner, pushSession: session, onActionClick } = note.data ?? {};
  if (!(await stillOwned(owner, session))) return;
  const target = onActionClick?.[action || 'default'];
  if (!target?.url) return;
  if (target.operation === 'sendRequest') {
    // Background button actions use the same GET method as Angular's worker.
    await fetch(target.url, { method: 'GET' });
    return;
  }
  if (target.operation !== 'navigateLastFocusedOrOpen') return;
  const url = new URL(target.url, self.location.origin);
  if (url.origin !== self.location.origin) return;
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const active = windows.find((client) => new URL(client.url).origin === url.origin);
  if (!(await stillOwned(owner, session))) return;
  if (active) {
    const client = await active.navigate(url.href);
    await client?.focus();
  } else {
    await self.clients.openWindow(url.href);
  }
}

importScripts('./ngsw-worker.js');
