import { chatNow } from './chat-clock';
import type { Message } from './chat.data';

type PendingMessage = Message & {
  pending?: boolean;
  failed?: boolean;
  waiting?: boolean;
  localPhotos?: unknown;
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

function outboxKey(userId: string): string {
  return `${LEGACY_OUTBOX_KEY}:${userId}`;
}

function readOutbox(key: string): unknown[] {
  try {
    const rows: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

function saveOutbox(key: string, rows: unknown[]): void {
  try {
    if (rows.length) localStorage.setItem(key, JSON.stringify(rows));
    else localStorage.removeItem(key);
  } catch {
    // The open chat can still send or retry when browser storage is unavailable.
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

export function outboxAdd(userId: string, message: PendingMessage): void {
  if (!userId || message.sender_id !== userId || !message.client_id) return;
  const { pending, failed, waiting, localPhotos, ...row } = message;
  void pending;
  void failed;
  void waiting;
  void localPhotos;
  const key = outboxKey(userId);
  const others = readOutbox(key).filter(
    (x) => !belongsTo(x, userId) || x.client_id !== row.client_id,
  );
  saveOutbox(key, [...others, row]);
}

export function outboxRemove(userId: string, clientId: string): void {
  if (!userId || !clientId) return;
  for (const key of [outboxKey(userId), LEGACY_OUTBOX_KEY]) {
    const rows = readOutbox(key);
    const kept = rows.filter((x) => !belongsTo(x, userId) || x.client_id !== clientId);
    if (kept.length !== rows.length) saveOutbox(key, kept);
  }
}

export function outboxFor(
  userId: string,
  channelId: string,
  onExpired?: (clientIds: string[]) => void,
): Message[] {
  if (!userId || !channelId) return [];
  const expired = new Set<string>();
  const cutoff = chatNow() - OUTBOX_MAX_AGE;
  const messages = new Map<string, QueuedMessage>();
  for (const key of [LEGACY_OUTBOX_KEY, outboxKey(userId)]) {
    const rows = readOutbox(key);
    const kept = rows.filter((row) => {
      if (!belongsTo(row, userId)) return true;
      if (row.expires_at && !(Date.parse(row.expires_at) > chatNow())) {
        if (row.channel_id === channelId) expired.add(row.client_id);
        return false;
      }
      if (!(Date.parse(row.created_at) > cutoff)) return false;
      if (row.channel_id === channelId) messages.set(row.client_id, row);
      return true;
    });
    if (kept.length !== rows.length) saveOutbox(key, kept);
  }
  if (expired.size) onExpired?.([...expired]);
  return [...messages.values()];
}
