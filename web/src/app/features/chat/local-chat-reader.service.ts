import { Injectable, inject } from '@angular/core';
import { SUPABASE } from '../../core/supabase';
import { chatNow } from './chat-clock';
import { ChatData, type ChannelOverview, type Message, type SearchHit } from './chat.data';
import { isEncryptedText } from './encrypted-text';
import { isSealed, SealedChatService } from './sealed-chat.service';

const SEARCH_PAGE = 40;

type Cursor = Pick<Message, 'created_at' | 'id'>;
export type LocalSearchHit = SearchHit & Pick<Message, 'expires_at' | 'updated_at'>;
type SearchScope = {
  user: string;
  club: string;
  channels: ReadonlySet<string>;
  channel?: string | null;
};

export function messageAvailable(row: Pick<Message, 'deleted_at' | 'expires_at'>): boolean {
  return !row.deleted_at && (row.expires_at === null || Date.parse(row.expires_at) > chatNow());
}

export function previewableChannel(channel: ChannelOverview): boolean {
  return (
    (channel.visibility === 'everyone' || channel.is_member) &&
    (!channel.expires_at || Date.parse(channel.expires_at) > chatNow())
  );
}

/** Read visible rows with the signed-in member's session. Search terms stay in memory. */
@Injectable({ providedIn: 'root' })
export class LocalChatReader {
  private readonly supabase = inject(SUPABASE);
  private readonly data = inject(ChatData);
  private readonly sealed = inject(SealedChatService);

  async preview(user: string, channel: ChannelOverview): Promise<string | null> {
    const latest = channel.last_message;
    if (
      !previewableChannel(channel) ||
      latest?.body !== 'Encrypted message' ||
      latest.deleted ||
      latest.media === 'gift'
    )
      return null;
    const token = await this.data.senderAuthorization(user);
    // The overview intentionally contains a placeholder, never the envelope.
    // Preview only the exact row shown in it.
    const { data, error } = await this.supabase
      .from('chat_messages')
      .select('*')
      .eq('channel_id', channel.id)
      .eq('created_at', latest.created_at)
      .is('deleted_at', null)
      .is('expires_at', null)
      .setHeader('Authorization', token)
      .limit(2)
      .abortSignal(AbortSignal.timeout(6000));
    if (error || data.length !== 1) return null;
    const row = data[0];
    if (row.view_once || row.gift || !isSealed(row) || row.sender_id !== latest.sender_id)
      return null;
    // Learn the current keys through the same trust checks used when opening a chat.
    await this.sealed.inspect(user, channel.id);
    const opened = await this.sealed.open(user, row);
    const text = opened.text.trim().replace(/\s+/g, ' ').slice(0, 120);
    if (text) return text;
    if (opened.location) return row.sealed_live_until ? '📍 Live location' : '📍 Location';
    const file = opened.files[0];
    if (!file) return null;
    if (file.mime.startsWith('audio/')) return '🎤 Voice message';
    if (file.mime.startsWith('video/')) return '🎥 Video';
    return opened.files.length > 1 ? `📷 ${opened.files.length} photos` : '📷 Photo';
  }

  async searchPage(
    scope: SearchScope,
    term: string,
    before?: Cursor,
  ): Promise<{ hits: LocalSearchHit[]; next: Cursor | undefined }> {
    if (!scope.channels.size) return { hits: [], next: undefined };
    const token = await this.data.senderAuthorization(scope.user);
    let query = this.supabase
      .from('chat_messages')
      .select('*')
      .eq('club_id', scope.club)
      .eq('kind', 'user')
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(SEARCH_PAGE + 1)
      .setHeader('Authorization', token)
      .abortSignal(AbortSignal.timeout(8000));
    if (scope.channel) query = query.eq('channel_id', scope.channel);
    if (before) {
      query = query.or(
        `created_at.lt.${before.created_at},and(created_at.eq.${before.created_at},id.lt.${before.id})`,
      );
    }
    const { data, error } = await query;
    if (error) throw error;
    const page = data.slice(0, SEARCH_PAGE);
    const last = page.at(-1);
    const next =
      last && data.length > SEARCH_PAGE ? { created_at: last.created_at, id: last.id } : undefined;
    return {
      hits: await this.findMatches(scope, page, term),
      next,
    };
  }

  /** Recheck hits after updates, a chat clear, or the tab resuming. */
  async refreshHits(scope: SearchScope, hits: LocalSearchHit[], term: string) {
    if (!hits.length) return [];
    const token = await this.data.senderAuthorization(scope.user);
    const { data, error } = await this.supabase
      .from('chat_messages')
      .select('*')
      .eq('club_id', scope.club)
      .in(
        'id',
        hits.map((h) => h.id),
      )
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .setHeader('Authorization', token)
      .abortSignal(AbortSignal.timeout(6000));
    if (error) throw error;
    const previous = new Map(hits.map((h) => [h.id, h]));
    return this.findMatches(scope, data, term, previous);
  }

  private async findMatches(
    scope: SearchScope,
    rows: Message[],
    term: string,
    previous?: ReadonlyMap<string, LocalSearchHit>,
  ) {
    const needle = term.toLowerCase();
    const inspected = new Map<string, Promise<unknown>>();
    const matches = await Promise.all(
      rows.map(async (row): Promise<LocalSearchHit | null> => {
        if (
          row.view_once ||
          row.gift ||
          !scope.channels.has(row.channel_id) ||
          !messageAvailable(row)
        )
          return null;
        let text = row.body;
        const old = previous?.get(row.id);
        if (isSealed(row)) {
          // The channel roster verifies that the member still belongs to the chat.
          // Never learn or replace a contact's pin outside the usual trust rules.
          try {
            let inspection = inspected.get(row.channel_id);
            if (!inspection) {
              inspection = this.sealed.inspect(scope.user, row.channel_id);
              inspected.set(row.channel_id, inspection);
            }
            await inspection;
            text =
              old?.updated_at === row.updated_at
                ? old.body
                : (await this.sealed.open(scope.user, row)).text;
          } catch {
            return null;
          }
        } else if (isEncryptedText(text)) {
          // Older shared-key messages keep the existing manual unlock flow.
          return null;
        }
        if (!messageAvailable(row) || !text.toLowerCase().includes(needle)) return null;
        const { id, channel_id, sender_id, created_at, expires_at, updated_at } = row;
        return { id, channel_id, sender_id, created_at, expires_at, updated_at, body: text };
      }),
    );
    return matches.filter((hit) => hit !== null);
  }
}
