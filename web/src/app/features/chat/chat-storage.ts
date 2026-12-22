import { previewStorage } from '../../core/preview-settings';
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

function legacyKeys(userId: string): string[] {
  return [LEGACY_OUTBOX_KEY, `${LEGACY_OUTBOX_KEY}:${userId}`];
}

function outboxKeys(userId: string): string[] {
  return [...legacyKeys(userId), outboxKey(userId)];
}

function readOutbox(key: string): unknown[] | null {
  try {
    const rows: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(rows) ? rows : null;
  } catch {
    // A failed read must never authorize overwriting existing messages.
    return null;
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
  return legacyKeys(userId).some((key) => readOutbox(key)?.some((row) => belongsTo(row, userId)));
}

// Keep all new sends in IndexedDB. A lock around localStorage alone cannot
// prevent another renderer from reading a stale copy after the lock changes hands.
type Queue = {
  rows: Map<string, QueuedMessage>;
  // Older tabs can write their localStorage snapshot back after cleanup. Keep
  // only the retired IDs until those rows age out, never a copy of legacy text.
  retired: Map<string, number>;
};

function olderRows(userId: string): Map<string, QueuedMessage> {
  const older = new Map<string, QueuedMessage>();
  for (const key of outboxKeys(userId)) {
    for (const row of readOutbox(key) ?? []) {
      if (!belongsTo(row, userId)) continue;
      if (key !== outboxKey(userId)) delete (row as OutboxMessage).draftCiphertext;
      older.set(row.client_id, row);
    }
  }
  return older;
}

function cleanOlderRows(userId: string, ids: Set<string>): boolean {
  if (!ids.size) return true;
  let cleared = true;
  for (const key of outboxKeys(userId)) {
    const rows = readOutbox(key);
    if (!rows) continue;
    const kept = rows.filter((row) => !belongsTo(row, userId) || !ids.has(row.client_id));
    if (kept.length !== rows.length && !saveOutbox(key, kept)) cleared = false;
  }
  return cleared;
}

// Read, check and mutate the account in one transaction. Resolve only on
// commit, so a failed write cannot clear the draft or consume an older row.
async function withQueue<T>(
  userId: string,
  mode: IDBTransactionMode,
  action: (
    messages: Map<string, QueuedMessage>,
    remove: (id: string) => void,
    put: (row: QueuedMessage) => void,
  ) => T,
): Promise<{ value: T; cleared: boolean }> {
  const cleanup = new Set<string>();
  const value = await previewStorage(mode, (store) => {
    const key = ['chat-outbox', userId];
    const request = store.get(key);
    let result: T;
    request.onsuccess = () => {
      const queue: Queue = request.result ?? { rows: new Map(), retired: new Map() };
      const older = olderRows(userId);
      const messages = new Map(older);
      let changed = false;
      for (const [id, until] of queue.retired) {
        if (older.has(id)) cleanup.add(id);
        messages.delete(id);
        if (until <= chatNow()) {
          queue.retired.delete(id);
          changed = true;
        }
      }
      for (const [id, row] of queue.rows) {
        if (belongsTo(row, userId)) messages.set(id, row);
      }
      const remove = (id: string) => {
        const removed = queue.rows.delete(id);
        if (removed) changed = true;
        // A renderer can still be waiting for the older tab's storage event.
        if (!removed || older.has(id)) {
          cleanup.add(id);
          queue.retired.set(id, chatNow() + OUTBOX_MAX_AGE);
          changed = true;
        }
      };
      result = action(messages, remove, (row) => {
        queue.rows.set(row.client_id, row);
        changed = true;
      });
      if (mode === 'readwrite' && changed) {
        if (queue.rows.size || queue.retired.size) store.put(queue, key);
        else store.delete(key);
      }
    };
    return () => result;
  });
  return { value, cleared: mode === 'readonly' || cleanOlderRows(userId, cleanup) };
}

function expired(row: QueuedMessage): boolean {
  return !!row.expires_at && !(Date.parse(row.expires_at) > chatNow());
}

function aged(row: QueuedMessage): boolean {
  return !(Date.parse(row.created_at) > chatNow() - OUTBOX_MAX_AGE);
}

export async function outboxAdd(
  userId: string,
  message: PendingMessage,
  replace?: string | null,
  current: () => boolean = () => true,
): Promise<boolean> {
  const { pending, failed, waiting, localPhotos, memoryOnly, ...row } = message;
  void memoryOnly;
  void pending;
  void failed;
  void waiting;
  void localPhotos;
  if (!userId || !belongsTo(row, userId)) return false;
  try {
    const { value } = await withQueue(userId, 'readwrite', (messages, remove, put) => {
      if (!current()) return false;
      if (replace) {
        const original = messages.get(replace);
        if (
          !original ||
          original.channel_id !== row.channel_id ||
          expired(original) ||
          aged(original)
        )
          return false;
        remove(replace);
      }
      put(row);
      return true;
    });
    return value;
  } catch {
    return false;
  }
}

export async function outboxRemove(userId: string, clientId: string): Promise<boolean> {
  if (!userId || !clientId) return false;
  try {
    const { cleared } = await withQueue(userId, 'readwrite', (_, remove) => remove(clientId));
    return cleared;
  } catch {
    return false;
  }
}

/** Draft previews must leave queued messages and expiry notices for the channel to restore. */
export async function outboxSubmittedDrafts(
  userId: string,
): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
  const drafts = new Map<string, Set<string>>();
  if (!userId) return drafts;
  const messages = await withQueue(userId, 'readonly', (rows) => rows)
    .then((result) => result.value)
    .catch(() => olderRows(userId));
  for (const row of messages.values()) {
    const snapshot = (row as OutboxMessage).draftCiphertext;
    if (typeof snapshot !== 'string') continue;
    const channelDrafts = drafts.get(row.channel_id) ?? new Set<string>();
    channelDrafts.add(snapshot);
    drafts.set(row.channel_id, channelDrafts);
  }
  return drafts;
}

export async function outboxFor(userId: string, channelId: string): Promise<OutboxMessage[]> {
  if (!userId || !channelId) return [];
  const { value } = await withQueue(userId, 'readonly', (messages) =>
    [...messages.values()].filter(
      (row) => row.channel_id === channelId && !expired(row) && !aged(row),
    ),
  );
  return value;
}

export async function restoreQueued(
  userId: string,
  channelId: string,
  onExpired?: (clientIds: string[]) => void,
  onSubmitted?: (channel: string, ciphertext: string) => void,
): Promise<OutboxMessage[]> {
  if (!userId || !channelId) return [];
  const elapsed: string[] = [];
  const submitted: [string, string][] = [];
  const { value } = await withQueue(userId, 'readwrite', (messages, remove) => {
    const pending: OutboxMessage[] = [];
    for (const row of messages.values()) {
      const snap = (row as OutboxMessage).draftCiphertext;
      const timedOut = expired(row);
      const stale = aged(row);
      if (row.channel_id !== channelId && !timedOut && !stale) continue;
      if (typeof snap === 'string') {
        if (row.channel_id !== channelId && !onSubmitted) continue;
        submitted.push([row.channel_id, snap]);
      }
      if (timedOut) elapsed.push(row.client_id);
      if (timedOut || stale) remove(row.client_id);
      else pending.push(row);
    }
    return pending;
  });
  for (const [channel, snapshot] of submitted) onSubmitted?.(channel, snapshot);
  if (elapsed.length) onExpired?.(elapsed);
  return value;
}
