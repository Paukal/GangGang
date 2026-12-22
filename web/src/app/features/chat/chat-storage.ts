import { chatNow } from './chat-clock';
import type { Message } from './chat.data';

export type OutboxMessage = Message & {
  /** Local-only encrypted snapshot for exact draft cleanup after a reload. */
  draftCiphertext?: string;
  blocked?: boolean;
  recipientsChanged?: boolean;
  deliveryUnknown?: boolean;
};

type PendingMessage = OutboxMessage & {
  pending?: boolean;
  failed?: boolean;
  waiting?: boolean;
  localPhotos?: unknown;
  memoryOnly?: boolean;
};

type QueuedMessage = Message & { client_id: string; sender_id: string };

const LEGACY_OUTBOX_KEY = 'gg-outbox';
const OUTBOX_MAX_AGE = 3 * 24 * 60 * 60 * 1000;
const LEGACY_DRAFT_KEY = /^gg-draft:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

/** Remove old drafts whose storage keys identify the chat alone. */
export function purgeLegacyDrafts(): void {
  try {
    const storage = localStorage;
    const legacyKeys: string[] = [];
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key && LEGACY_DRAFT_KEY.test(key)) legacyKeys.push(key);
    }
    // Collect keys first because removing one can change the storage order.
    for (const key of legacyKeys) storage.removeItem(key);
  } catch {
    // Browser settings can make storage unavailable.
  }
}

function draftKey(userId: string, channelId: string): string {
  return `gg-draft:${userId}:${channelId}`;
}

export function readDraft(userId: string, channelId: string): string {
  if (!userId || !channelId) return '';
  try {
    // Older draft keys have no owner and are deliberately ignored.
    return localStorage.getItem(draftKey(userId, channelId)) ?? '';
  } catch {
    return '';
  }
}

export function writeDraft(userId: string, channelId: string, text: string): void {
  if (!userId || !channelId) return;
  try {
    const key = draftKey(userId, channelId);
    if (text.trim()) localStorage.setItem(key, text);
    else localStorage.removeItem(key);
  } catch {
    // Draft persistence is optional when storage is unavailable or full.
  }
}

export function clearDraft(userId: string, channelId: string): void {
  writeDraft(userId, channelId, '');
}

export function clearMatchingLegacyDraft(userId: string, channelId: string, text: string): void {
  if (text && readDraft(userId, channelId) === text) clearDraft(userId, channelId);
}

export function purgeAccountLegacyDrafts(userId: string): boolean {
  if (!userId) return false;
  try {
    const prefix = `gg-draft:${userId}:`;
    const keys: string[] = [];
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (key?.startsWith(prefix)) keys.push(key);
    }
    let cleared = true;
    for (const key of keys) {
      try {
        localStorage.removeItem(key);
        if (localStorage.getItem(key) !== null) cleared = false;
      } catch {
        // Keep trying the remaining drafts after a partial failure.
        cleared = false;
      }
    }
    return cleared;
  } catch {
    return false;
  }
}

function outboxKey(userId: string): string {
  // A 7.9 tab would send the placeholder as plaintext, then delete the envelope.
  return `gg-sealed-outbox:${userId}`;
}

function outboxKeys(userId: string): string[] {
  return [LEGACY_OUTBOX_KEY, `${LEGACY_OUTBOX_KEY}:${userId}`, outboxKey(userId)];
}

function readOutbox(key: string): unknown[] {
  try {
    const rows: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

function saveOutbox(key: string, rows: unknown[]): boolean {
  try {
    if (rows.length) localStorage.setItem(key, JSON.stringify(rows));
    else localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

function belongsTo(row: unknown, userId: string): row is QueuedMessage {
  if (!row || typeof row !== 'object') return false;
  const m = row as Partial<Message>;
  return (
    m.sender_id === userId &&
    typeof m.client_id === 'string' &&
    !!m.client_id &&
    typeof m.channel_id === 'string' &&
    typeof m.created_at === 'string' &&
    typeof m.body === 'string'
  );
}

// Earlier clients stored pending messages as plaintext. Keep them available
// for explicit review by their author, and disclose that before signing out.
export function hasLegacyOutbox(userId: string): boolean {
  return [LEGACY_OUTBOX_KEY, `${LEGACY_OUTBOX_KEY}:${userId}`].some((key) =>
    readOutbox(key).some((row) => belongsTo(row, userId)),
  );
}

export function outboxAdd(
  userId: string,
  message: PendingMessage,
  replace?: string | null,
): boolean {
  if (!userId || message.sender_id !== userId || !message.client_id) return false;
  const { pending, failed, waiting, localPhotos, memoryOnly, ...row } = message;
  void memoryOnly;
  void pending;
  void failed;
  void waiting;
  void localPhotos;
  const key = outboxKey(userId);
  const others = readOutbox(key).filter(
    (x) => !belongsTo(x, userId) || (x.client_id !== row.client_id && x.client_id !== replace),
  );
  return saveOutbox(key, [...others, row]);
}

export function outboxRemove(userId: string, clientId: string): void {
  if (!userId || !clientId) return;
  for (const key of outboxKeys(userId)) {
    const rows = readOutbox(key);
    const kept = rows.filter((x) => !belongsTo(x, userId) || x.client_id !== clientId);
    if (kept.length !== rows.length) saveOutbox(key, kept);
  }
}

/** Draft previews must leave queued messages and expiry notices for the channel to restore. */
export function outboxSubmittedDrafts(userId: string): ReadonlyMap<string, ReadonlySet<string>> {
  const drafts = new Map<string, Set<string>>();
  if (!userId) return drafts;
  for (const row of readOutbox(outboxKey(userId))) {
    if (!belongsTo(row, userId)) continue;
    const snapshot = (row as OutboxMessage).draftCiphertext;
    if (typeof snapshot !== 'string') continue;
    const channelDrafts = drafts.get(row.channel_id) ?? new Set<string>();
    channelDrafts.add(snapshot);
    drafts.set(row.channel_id, channelDrafts);
  }
  return drafts;
}

export function outboxFor(
  userId: string,
  channelId: string,
  onExpired?: (clientIds: string[]) => void,
  onSubmitted?: (channel: string, ciphertext: string) => void,
): OutboxMessage[] {
  if (!userId || !channelId) return [];
  const expired = new Set<string>();
  const cutoff = chatNow() - OUTBOX_MAX_AGE;
  const messages = new Map<string, QueuedMessage>();
  for (const key of outboxKeys(userId)) {
    const rows = readOutbox(key);
    const kept = rows.filter((row) => {
      if (!belongsTo(row, userId)) return true;
      const snap = (row as OutboxMessage).draftCiphertext;
      const elapsed = !!row.expires_at && !(Date.parse(row.expires_at) > chatNow());
      const aged = !(Date.parse(row.created_at) > cutoff);
      if (
        (row.channel_id === channelId || elapsed || aged) &&
        key === outboxKey(userId) &&
        typeof snap === 'string'
      ) {
        // Only a full restore can retire a different chat's draft snapshot safely.
        if (row.channel_id !== channelId && !onSubmitted) return true;
        onSubmitted?.(row.channel_id, snap);
      }
      if (elapsed) {
        expired.add(row.client_id);
        return false;
      }
      if (aged) return false;
      if (row.channel_id === channelId) messages.set(row.client_id, row);
      return true;
    });
    if (kept.length !== rows.length) saveOutbox(key, kept);
  }
  if (expired.size) onExpired?.([...expired]);
  return [...messages.values()];
}
