import { Injectable, inject } from '@angular/core';
import { SUPABASE } from '../../core/supabase';
import { chatNow, messageDeadline } from './chat-clock';
import {
  ChatData,
  type Channel,
  type ChannelOverview,
  type Message,
  type SearchHit,
} from './chat.data';
import { isEncryptedText } from './encrypted-text';
import { isSealed, SealedChatService } from './sealed-chat.service';

const SEARCH_PAGE = 40;

type Cursor = Pick<Message, 'created_at' | 'id'>;
export type LocalSearchHit = SearchHit &
  Pick<Message, 'expires_at' | 'updated_at'> & { sealed: boolean };
export type SearchChannel = Pick<
  Channel,
  'id' | 'slug' | 'name' | 'visibility' | 'expires_at' | 'kind'
> & { is_member: boolean };
type SearchScope = {
  user: string;
  club: string;
  channels: ReadonlyMap<string, SearchChannel>;
  channel?: string | null;
};

export function searchable(
  row: Pick<LocalSearchHit, 'created_at' | 'expires_at' | 'sealed'>,
  channel: SearchChannel | undefined,
  now = chatNow(),
): boolean {
  // Administrators can still moderate legacy rows in private rooms.
  return (
    !!channel &&
    (!row.sealed || channel.visibility !== 'members' || channel.is_member) &&
    messageDeadline(row, channel) > now
  );
}

export function previewableChannel(channel: ChannelOverview): boolean {
  const latest = channel.last_message;
  return (
    !!latest &&
    !latest.deleted &&
    latest.media !== 'gift' &&
    latest.body === 'Encrypted message' &&
    (channel.visibility === 'everyone' || channel.is_member) &&
    messageDeadline(latest, channel) > chatNow()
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
    if (!latest || !previewableChannel(channel)) return null;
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
    if (
      row.channel_id !== channel.id ||
      row.created_at !== latest.created_at ||
      row.deleted_at ||
      row.expires_at ||
      row.view_once ||
      row.gift ||
      !isSealed(row) ||
      row.sender_id !== latest.sender_id ||
      !previewableChannel(channel)
    )
      return null;
    // Learn the current keys through the same trust checks used when opening a chat.
    await this.sealed.inspect(user, channel.id);
    if (!previewableChannel(channel)) return null;
    const opened = await this.sealed.open(user, row);
    if (!previewableChannel(channel)) return null;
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
        const channel = scope.channels.get(row.channel_id);
        const sealed = isSealed(row);
        const eligible = () =>
          !row.deleted_at &&
          !row.view_once &&
          !row.gift &&
          (!scope.channel || scope.channel === row.channel_id) &&
          searchable({ ...row, sealed }, channel);
        if (!eligible()) return null;
        let text = row.body;
        const old = previous?.get(row.id);
        if (sealed) {
          // The channel roster verifies that the member still belongs to the chat.
          // Never learn or replace a contact's pin outside the usual trust rules.
          try {
            let inspection = inspected.get(row.channel_id);
            if (!inspection) {
              inspection = this.sealed.inspect(scope.user, row.channel_id);
              inspected.set(row.channel_id, inspection);
            }
            await inspection;
            if (!eligible()) return null;
            text =
              old?.sealed &&
              old.channel_id === row.channel_id &&
              old.sender_id === row.sender_id &&
              old.created_at === row.created_at &&
              old.updated_at === row.updated_at
                ? old.body
                : (await this.sealed.open(scope.user, row)).text;
          } catch {
            return null;
          }
        } else if (isEncryptedText(text)) {
          // Older shared-key messages keep the existing manual unlock flow.
          return null;
        }
        if (!eligible() || !text.toLowerCase().includes(needle)) return null;
        const { id, channel_id, sender_id, created_at, expires_at, updated_at } = row;
        return {
          id,
          channel_id,
          sender_id,
          created_at,
          expires_at,
          updated_at,
          body: text,
          sealed,
        };
      }),
    );
    return matches.filter((hit) => hit !== null);
  }
}
