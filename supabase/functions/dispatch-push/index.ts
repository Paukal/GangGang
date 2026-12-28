// dispatch-push: sends queued Web Push messages (the notification_deliveries outbox),
// and removes stored files queued in storage_cleanup (e.g. photos of expired channels;
// the database may not delete stored files itself).
//
// Called by Postgres (pg_net trigger + a once-a-minute cron sweep) with the
// x-dispatch-secret header. The secret lives in Vault; the database checks it in
// claim/complete, so this function holds no copy of it. Deployed with
// verify_jwt = false (see supabase/config.jsonc); a caller without the secret
// can't claim anything.
//
// Secrets: VAPID_KEYS (JSON from scripts/gen-vapid.mjs), VAPID_SUBJECT (mailto: or https: contact).
// Optional: PUBLIC_SUPABASE_URL, the project URL phones can reach (defaults to SUPABASE_URL,
// which is already public on hosted projects; set it for the local stack).
import * as webpush from 'jsr:@negrel/webpush@0.5.0';
import { HttpError, handler, json } from '../_shared/http.ts';
import { adminClient } from '../_shared/supabase.ts';

interface Subscription {
  endpoint: string;
  p256dh: string;
  preview?: { user: string; message: string; token: string } | null;
  auth: string;
}
interface Action {
  action: string;
  title: string;
  /** Runs in the background through push-action. */
  token?: string;
  /** Opens this page instead. */
  url?: string;
}
interface Delivery {
  id: string;
  attempt: number;
  user_id: string;
  title: string;
  body: string;
  url: string | null;
  collapse_key: string | null;
  /** Earliest chat or message deadline. Absent on older database versions. */
  chat_expires_at?: string | null;
  /** Unread count for the app-icon badge. */
  badge: number | null;
  /** Chat pushes: the chat's name and unread count (the phone merges 3+ chats into one). */
  group_count?: number | null;
  group_label?: string | null;
  /** One-time token: the service worker opens it when the notification is swiped away. */
  dismiss?: string | null;
  /** One-time token: the service worker opens it when the push arrives ("phone connected"). */
  reach?: string | null;
  actions: Action[] | null;
  subscriptions: Subscription[];
}
interface Result {
  id: string;
  attempt: number;
  failed: string[];
  sent: string[];
  gone: string[];
  error: string | null;
}

let appServer: Promise<webpush.ApplicationServer> | null = null;

function server(): Promise<webpush.ApplicationServer> {
  appServer ??= (async () => {
    const raw = Deno.env.get('VAPID_KEYS');
    if (!raw) throw new HttpError(500, 'not_configured', 'VAPID_KEYS is not set');
    const vapidKeys = await webpush.importVapidKeys(JSON.parse(raw));
    return await webpush.ApplicationServer.new({
      contactInformation: Deno.env.get('VAPID_SUBJECT') ?? 'mailto:admin@example.com',
      vapidKeys,
    });
  })();
  return appServer;
}

/** Web Push "Topic" header: max 32 URL-safe base64 characters. */
function topic(key: string | null): string | undefined {
  if (!key) return undefined;
  const t = key.replace(/[^A-Za-z0-9_-]/g, '').slice(-32);
  return t || undefined;
}

const functionsBase = `${(Deno.env.get('PUBLIC_SUPABASE_URL') ?? Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '')}/functions/v1`;

/** An incoming call (its link opens the call): short-lived and rings longer. */
function isRinging(d: Delivery): boolean {
  return d.collapse_key === 'call' && /[?&]call=/.test(d.url ?? '');
}

/** A silent phone check-in (see queue_phone_checkins): no `notification` key, so Angular's worker
 * shows nothing; our sw.js shows a silent one, reports "phone connected" and closes it. */
function isCheckin(d: Delivery): boolean {
  return d.collapse_key === 'checkin';
}

/** Payload understood by Angular's service worker (ngsw): shows the notification, opens `url` on click. */
function payload(d: Delivery, preview?: Subscription['preview']): string {
  if (isCheckin(d)) {
    return JSON.stringify({
      owner: d.user_id,
      checkin: { reach: d.reach ? `${functionsBase}/push-action?t=${d.reach}` : null },
    });
  }
  const url = d.url ?? '/';
  // Android shows up to 2 buttons; iPhone shows none and just opens the app on tap.
  const actions = (d.actions ?? []).slice(0, 2);
  const onActionClick: Record<string, { operation: string; url: string }> = {
    default: { operation: 'navigateLastFocusedOrOpen', url },
  };
  for (const a of actions) {
    onActionClick[a.action] = a.token
      ? { operation: 'sendRequest', url: `${functionsBase}/push-action?t=${a.token}` }
      : { operation: 'navigateLastFocusedOrOpen', url: a.url ?? url };
  }
  const body = JSON.stringify({
    // Keep the capability outside notification.data so it is never attached
    // to the displayed notification or reused in a grouped summary.
    owner: d.user_id,
    preview: preview ?? undefined,
    notification: {
      title: plainEmoji(d.title),
      body: plainEmoji(d.body),
      icon: '/icons/icon-192x192.png',
      // Status-bar icon: Android uses only its shape, so white on transparent.
      badge: '/icons/badge-96.png',
      tag: d.collapse_key ?? d.id,
      // Alert (sound/vibration) again even when replacing the channel's notification.
      renotify: true,
      silent: false,
      vibrate: isRinging(d) ? [600, 300, 600, 300, 600, 300, 600, 300, 600] : [90, 70, 90],
      requireInteraction: isRinging(d),
      actions: actions.map((a) => ({ action: a.action, title: a.title })),
      data: {
        url,
        // Read by our service worker (sw.js) to set the number on the app icon.
        badge: d.badge ?? null,
        dismiss: d.dismiss ? `${functionsBase}/push-action?t=${d.dismiss}` : null,
        reach: d.reach ? `${functionsBase}/push-action?t=${d.reach}` : null,
        // Tests always report arrival (normal pushes at most every 2 minutes).
        forceReach: d.collapse_key === 'test',
        chat: d.collapse_key?.startsWith('chat:')
          ? {
              label: plainEmoji(d.group_label ?? ''),
              count: d.group_count ?? 1,
              url,
              // The newest line, for the "N new messages in K chats" summary.
              latest: plainEmoji(d.body.split('\n').pop() ?? '').slice(0, 120),
            }
          : null,
        onActionClick,
      },
    },
  });
  // Web Push payloads are size-limited. Never lose a notification to a preview.
  return preview && new TextEncoder().encode(body).length > 3800 ? payload(d) : body;
}

async function send(as: webpush.ApplicationServer, d: Delivery): Promise<Result> {
  const result: Result = { id: d.id, attempt: d.attempt, sent: [], gone: [], failed: [], error: null };
  // A queued alert cannot outlive its chat, direct-message window or timer.
  const normalTtl = isCheckin(d) ? 20 * 60 : isRinging(d) ? 60 : 3 * 24 * 3600;
  const ttl = d.chat_expires_at == null ? normalTtl
    : Math.min(normalTtl, Math.floor((Date.parse(d.chat_expires_at) - Date.now()) / 1000));
  if (!(ttl > 0)) {
    // No time left to hand off. Leave the endpoints untouched. The next
    // claim rechecks expiration and retires this delivery without sending.
    result.error = 'Chat expired before dispatch';
    return result;
  }
  const errors: string[] = [];
  await Promise.all(
    d.subscriptions.map(async (s) => {
      try {
        await as
          .subscribe({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } })
          .pushTextMessage(payload(d, s.preview), {
            // Check-ins: low priority (a sleeping phone takes it when it wakes anyway) and dropped
            // after 20 minutes, before the next one.
            urgency: isCheckin(d) ? webpush.Urgency.Low : webpush.Urgency.High,
            ttl,
            topic: topic(d.collapse_key),
          });
        result.sent.push(s.endpoint);
      } catch (e) {
        if (e instanceof webpush.PushMessageError) {
          const status = e.response.status;
          // Retire gone endpoints only. Retry network failures, timeouts, throttling and 5xx.
          if (status === 404 || status === 410) result.gone.push(s.endpoint);
          else if (status >= 400 && status < 500 && ![408, 425, 429].includes(status)) {
            result.failed.push(s.endpoint);
          }
          errors.push(`HTTP ${status}`);
        } else {
          errors.push(String(e).slice(0, 200));
        }
      }
    }),
  );
  result.error = errors.length ? errors.join('; ') : null;
  return result;
}

Deno.serve(
  handler(async (req) => {
    const secret = req.headers.get('x-dispatch-secret');
    if (!secret) throw new HttpError(401, 'unauthenticated', 'Missing dispatch secret');
    const db = adminClient();
    const as = await server();

    let total = 0;
    // A few batches per call; anything left is picked up by the next kick or sweep.
    for (let round = 0; round < 5; round++) {
      const { data, error } = await db.rpc('claim_push_deliveries', { p_secret: secret, p_limit: 100 });
      if (error) {
        if (error.code === '42501') throw new HttpError(403, 'forbidden', 'Invalid dispatch secret');
        throw error;
      }
      const batch = (data ?? []) as Delivery[];
      if (!batch.length) break;
      const results = await Promise.all(batch.map((d) => send(as, d)));
      const done = await db.rpc('complete_push_deliveries', { p_secret: secret, p_results: results });
      if (done.error) throw done.error;
      total += batch.length;
    }

    let removed = 0;
    for (let round = 0; round < 5; round++) {
      const { data, error } = await db.rpc('claim_storage_cleanup', { p_secret: secret, p_limit: 200 });
      if (error) throw error;
      const rows = (data ?? []) as { id: number; bucket: string; name: string }[];
      if (!rows.length) break;
      const done: number[] = [];
      const errors: string[] = [];
      const buckets = new Map<string, { id: number; name: string }[]>();
      for (const r of rows) buckets.set(r.bucket, [...(buckets.get(r.bucket) ?? []), r]);
      for (const [bucket, items] of buckets) {
        // Removing a file that's already gone is not an error.
        const res = await db.storage.from(bucket).remove(items.map((i) => i.name));
        if (res.error) errors.push(`${bucket}: ${res.error.message}`);
        else done.push(...items.map((i) => i.id));
      }
      const fin = await db.rpc('complete_storage_cleanup', {
        p_secret: secret,
        p_done: done,
        p_error: errors.length ? errors.join('; ') : null,
      });
      if (fin.error) throw fin.error;
      removed += done.length;
      if (errors.length) break;
    }
    return json({ processed: total, removed });
  }),
);

/**
 * Phones can't show club emoji pictures in a notification, so ":party_cat:" becomes
 * "“party cat”". Codes need a letter, so times like 10:30:45 stay as they are.
 */
function plainEmoji(text: string): string {
  return text.replace(/:([a-z0-9_]*[a-z][a-z0-9_]*):/g, (_, name: string) => `“${name.replace(/_/g, ' ')}”`);
}
