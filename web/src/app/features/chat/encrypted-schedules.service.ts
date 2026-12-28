import { Injectable, inject } from '@angular/core';
import { SUPABASE } from '../../core/supabase';
import type { Json } from '../../data/database.types';
import { ChatData, ChatSessionChanged, type Message } from './chat.data';
import { containsChatKey } from './encrypted-text';
import { SealedChatService, canReceive, type KeyStatus } from './sealed-chat.service';

export interface ScheduleData {
  channelId: string;
  senderId: string;
  body?: string;
  status?: KeyStatus | null;
  mentions?: string[];
}

export interface ScheduleItem {
  id: string;
  send_at: string;
  status: string;
  text: string | null;
  encrypted: boolean;
  mentions: string[];
  changed: boolean;
}

@Injectable({ providedIn: 'root' })
export class EncryptedSchedules {
  private readonly chat = inject(ChatData);
  private readonly secure = inject(SealedChatService);
  private readonly db = inject(SUPABASE);

  async list({ channelId, senderId }: ScheduleData): Promise<ScheduleItem[]> {
    const authorization = await this.chat.senderAuthorization(senderId);
    const { data, error } = await this.db
      .from('chat_scheduled_messages')
      .select(
        'id, body, send_at, status, error, created_at, mentions, sealed_client_id, sealed_envelope',
      )
      .eq('channel_id', channelId)
      .eq('user_id', senderId)
      .in('status', ['pending', 'failed'])
      .order('send_at')
      .abortSignal(AbortSignal.timeout(20_000))
      .setHeader('Authorization', authorization);
    if (error) throw error;
    return Promise.all(
      data.map(async (row) => {
        const encrypted = row.sealed_envelope !== null;
        let text: string | null = encrypted ? null : row.body;
        if (row.sealed_envelope && row.sealed_client_id) {
          try {
            const message = {
              kind: 'user',
              channel_id: channelId,
              sender_id: senderId,
              client_id: row.sealed_client_id,
              reply_to: null,
              created_at: row.created_at,
              payload: { sealed: row.sealed_envelope, paths: [] },
            } as unknown as Message;
            text = (await this.secure.open(senderId, message)).text;
          } catch {
            // A different browser may not hold the key. Removal remains available.
          }
        }
        return {
          id: row.id,
          send_at: row.send_at,
          status: row.status,
          text,
          encrypted,
          mentions: row.mentions,
          changed: row.error === 'P7502',
        };
      }),
    );
  }

  async prepare(data: ScheduleData, text: string, sendAt: string, replace?: ScheduleItem) {
    const { senderId, channelId, status } = data;
    if (
      !status?.unlocked ||
      status.peers.some((p) => p.changed) ||
      !text.trim() ||
      text.length > 4000 ||
      containsChatKey(text)
    )
      throw new Error('Check chat keys and message text.');
    const clientId = crypto.randomUUID();
    // An edited draft may no longer mention the same people.
    const selected = replace
      ? text === replace.text
        ? replace.mentions
        : []
      : (data.mentions ?? []);
    const mentions = status.peers
      .filter((p) => canReceive(p) && selected.includes(p.user))
      .map((p) => p.user);
    const payload = await this.secure.encrypt(
      { channel_id: channelId, sender_id: senderId, client_id: clientId, reply_to: null },
      text,
      [],
      null,
      null,
      status,
      { mentions },
    );
    return {
      p_channel_id: channelId,
      p_client_id: clientId,
      p_envelope: payload.sealed,
      p_roster: payload.roster as unknown as Json,
      p_send_at: sendAt,
      p_replace_id: replace?.id,
      p_mentions: mentions,
    };
  }

  async save(
    senderId: string,
    request: Awaited<ReturnType<EncryptedSchedules['prepare']>>,
    active: () => boolean,
  ) {
    const authorization = await this.chat.senderAuthorization(senderId);
    if (!active()) throw new ChatSessionChanged();
    const { error } = await this.db
      .rpc('schedule_sealed_message', request)
      .abortSignal(AbortSignal.timeout(30_000))
      .setHeader('Authorization', authorization);
    if (error) throw error;
  }
}
