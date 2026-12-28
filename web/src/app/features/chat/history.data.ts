import type { AppSupabaseClient } from '../../core/supabase';
import type { Json } from '../../data/database.types';
import type { Message } from './chat.data';
import type { HistoryAccess } from './delivery.crypto';
import type { HistoryBackup } from './history.crypto';
import type { Identity } from './sealed.crypto';

export class HistoryUnavailable extends Error {}
export class MessageNotShared extends Error {}

export class ChatHistoryData {
  // Coalesce readers of this exact row without retaining a message after
  // eviction, persisting a second archive or caching a failed lookup.
  private entries = new WeakMap<
    Message,
    { user: string; revision: number; digest: string; value: Promise<string> }
  >();
  constructor(
    private readonly db: AppSupabaseClient,
    private readonly authorize: (user: string) => Promise<string>,
  ) {}

  async status(user: string) {
    const token = await this.authorize(user);
    const { data, error } = await this.db
      .rpc('chat_history_status')
      .abortSignal(AbortSignal.timeout(15000))
      .setHeader('Authorization', token);
    if (error) throw error;
    if (data === null) return null;
    const record = data as unknown as HistoryBackup;
    if (
      record?.version !== 1 ||
      !record.credential ||
      !record.consent ||
      !record.recovery ||
      !record.wrapped
    )
      throw new Error('Invalid chat backup');
    return record;
  }

  async enable(user: string, identity: Identity, backup: HistoryBackup, check: () => void) {
    const token = await this.authorize(user);
    check();
    const { error } = await this.db
      .rpc('chat_history_enable', {
        p_keys: identity.keys as unknown as Json,
        p_credential: backup.credential,
        p_wrapped: backup.wrapped,
        p_consent: backup.consent,
        p_recovery: backup.recovery,
        p_rotation_secret: identity.rotationSecret,
      })
      .abortSignal(AbortSignal.timeout(15000))
      .setHeader('Authorization', token);
    if (error) throw error;
    check();
    const saved = await this.status(user);
    if (
      !saved ||
      saved.consent !== backup.consent ||
      saved.credential !== backup.credential ||
      saved.wrapped !== backup.wrapped ||
      saved.recovery !== backup.recovery
    )
      throw new Error('Backup not confirmed');
  }

  async get(user: string, row: Message, revision: number, digest: string) {
    const previous = this.entries.get(row);
    if (previous?.user === user && previous.digest === digest && previous.revision === revision)
      return previous.value;
    const value = this.fetch(user, row.id, digest);
    this.entries.set(row, { user, revision, digest, value });
    try {
      return await value;
    } catch (error) {
      if (this.entries.get(row)?.value === value) this.entries.delete(row);
      throw error;
    }
  }

  private async fetch(user: string, id: string, digest: string) {
    const token = await this.authorize(user);
    const { data, error, status } = await this.db
      .rpc('chat_history_get', { p_message_id: id, p_digest: digest })
      .abortSignal(AbortSignal.timeout(15000))
      .setHeader('Authorization', token);
    if (error && status && status < 500 && status !== 408 && status !== 429) throw error;
    if (error || !data) throw new HistoryUnavailable();
    return data;
  }

  // Read only still-visible, eligible messages. Reuse normal signature, context
  // and delivery checks. A failed item stays eligible on the next pass.
  async backfill(
    user: string,
    identity: Identity,
    backup: HistoryBackup,
    check: () => void,
    open: (row: Message, access: HistoryAccess) => Promise<void>,
  ) {
    const { archiveConsent, historyProof } = await import('./history.crypto');
    const key = await archiveConsent(user, identity.keys, backup.consent);
    const proof = await historyProof(identity.rotationSecret);
    let cursor: string | undefined;
    let missed = 0;
    const limit = 25;
    for (;;) {
      check();
      const token = await this.authorize(user);
      check();
      const page = await this.db
        .rpc('chat_history_missing', { p_before: cursor, p_limit: limit })
        .abortSignal(AbortSignal.timeout(30000))
        .setHeader('Authorization', token);
      if (page.error || !Array.isArray(page.data)) throw new Error('Cannot read chat history');
      const rows = page.data as unknown as Array<Message & { digest: string }>;
      const items: { id: string; digest: string; wrapped: string }[] = [];
      for (const row of rows) {
        check();
        if (row.deleted_at || row.expires_at || row.view_once || row.sealed_live_until) continue;
        let item: (typeof items)[number] | undefined;
        try {
          await open(row, {
            archive: {
              key,
              save: (digest, wrapped) => {
                if (digest === row.digest) item = { id: row.id, digest, wrapped };
              },
            },
          });
          if (item) items.push(item);
        } catch {
          missed++;
        }
      }
      if (items.length) {
        const token = await this.authorize(user);
        check();
        const { error, data } = await this.db
          .rpc('chat_history_put', {
            p_items: items,
            p_keys: identity.keys as unknown as Json,
            p_proof: proof,
          })
          .abortSignal(AbortSignal.timeout(30000))
          .setHeader('Authorization', token);
        if (error || !Array.isArray(data)) throw new Error('Cannot save chat history');
        missed += items.filter((item) => !data.includes(item.digest)).length;
      }
      check();
      if (rows.length < limit) return missed;
      const next = rows.at(-1)?.id;
      if (!next || (cursor && next >= cursor)) throw new Error('Invalid history cursor');
      cursor = next;
    }
  }
}
