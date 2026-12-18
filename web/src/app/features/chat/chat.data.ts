import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { SUPABASE } from '../../core/supabase';
import type { Tables } from '../../data/database.types';

export type Channel = Tables<'chat_channels'>;
export type Message = Tables<'chat_messages'>;
/** One person's reaction to a message; emoji null = removed. */
export type Reaction = Pick<
  Tables<'chat_reactions'>,
  'message_id' | 'user_id' | 'emoji' | 'updated_at'
>;

export interface ChannelOverview {
  id: string;
  slug: string;
  name: string;
  description: string;
  kind: 'public' | 'announcements';
  position: number;
  is_archived: boolean;
  muted: boolean;
  unread: number;
  last_message: {
    body: string;
    kind: 'user' | 'system';
    created_at: string;
    deleted: boolean;
    sender_first_name: string | null;
  } | null;
}

export const PAGE_SIZE = 40;

@Injectable({ providedIn: 'root' })
export class ChatData {
  private readonly supabase = inject(SUPABASE);

  async overview(clubId: string): Promise<ChannelOverview[]> {
    const { data, error } = await this.supabase.rpc('chat_overview', { p_club_id: clubId });
    if (error) throw error;
    return (data ?? []) as unknown as ChannelOverview[];
  }

  async channelBySlug(clubId: string, slug: string): Promise<Channel | null> {
    const { data, error } = await this.supabase
      .from('chat_channels')
      .select('*')
      .eq('club_id', clubId)
      .eq('slug', slug)
      .maybeSingle();
    if (error) throw error;
    return data;
  }

  /** Newest first. Pass the oldest loaded message to page backwards (keyset). */
  async messages(
    channelId: string,
    before?: Pick<Message, 'created_at' | 'id'>,
  ): Promise<Message[]> {
    let q = this.supabase
      .from('chat_messages')
      .select('*')
      .eq('channel_id', channelId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(PAGE_SIZE);
    if (before) {
      q = q.or(
        `created_at.lt.${before.created_at},and(created_at.eq.${before.created_at},id.lt.${before.id})`,
      );
    }
    const { data, error } = await q;
    if (error) throw error;
    return data;
  }

  /** Messages created or changed after `since` (backfill after reconnecting). */
  async changedSince(channelId: string, since: string): Promise<Message[]> {
    const { data, error } = await this.supabase
      .from('chat_messages')
      .select('*')
      .eq('channel_id', channelId)
      .gt('updated_at', since)
      .order('created_at')
      .limit(200);
    if (error) throw error;
    return data;
  }

  async send(channelId: string, body: string, clientId: string): Promise<Message> {
    const { data, error } = await this.supabase.rpc('send_message', {
      p_channel_id: channelId,
      p_body: body,
      p_client_id: clientId,
    });
    if (error) throw error;
    return data as Message;
  }

  async edit(id: string, body: string): Promise<Message> {
    const { data, error } = await this.supabase.rpc('edit_message', {
      p_message_id: id,
      p_body: body,
    });
    if (error) throw error;
    return data as Message;
  }

  async remove(id: string): Promise<void> {
    const { error } = await this.supabase.rpc('delete_message', { p_message_id: id });
    if (error) throw error;
  }

  /** Current reactions to the given messages. */
  async reactions(messageIds: string[]): Promise<Reaction[]> {
    if (!messageIds.length) return [];
    const { data, error } = await this.supabase
      .from('chat_reactions')
      .select('message_id, user_id, emoji, updated_at')
      .in('message_id', messageIds);
    if (error) throw error;
    return data;
  }

  /** Reactions in a channel changed after `since` (backfill after reconnecting). */
  async reactionsChangedSince(channelId: string, since: string): Promise<Reaction[]> {
    const { data, error } = await this.supabase
      .from('chat_reactions')
      .select('message_id, user_id, emoji, updated_at')
      .eq('channel_id', channelId)
      .gt('updated_at', since)
      .limit(500);
    if (error) throw error;
    return data;
  }

  /** Sets the caller's reaction (one per message); null removes it. */
  async setReaction(messageId: string, emoji: string | null): Promise<void> {
    const { error } = await this.supabase.rpc('set_reaction', {
      p_message_id: messageId,
      p_emoji: emoji as string,
    });
    if (error) throw error;
  }

  /** Live reaction changes in one channel. */
  reactionChanges(channelId: string): Observable<Reaction> {
    return new Observable<Reaction>((subscriber) => {
      const channel = this.supabase
        .channel(`chat-reactions:${channelId}`)
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'chat_reactions',
            filter: `channel_id=eq.${channelId}`,
          },
          (payload) => {
            if (payload.new && 'message_id' in payload.new)
              subscriber.next(payload.new as Reaction);
          },
        )
        .subscribe();
      return () => void this.supabase.removeChannel(channel);
    });
  }

  async markRead(channelId: string, at?: string): Promise<void> {
    const { error } = await this.supabase.rpc('mark_channel_read', {
      p_channel_id: channelId,
      p_at: at,
    });
    if (error) throw error;
  }

  async setMuted(channelId: string, muted: boolean): Promise<void> {
    const { error } = await this.supabase.rpc('set_channel_muted', {
      p_channel_id: channelId,
      p_muted: muted,
    });
    if (error) throw error;
  }

  async createChannel(clubId: string, name: string, description: string): Promise<Channel> {
    const { data, error } = await this.supabase.rpc('create_channel', {
      p_club_id: clubId,
      p_name: name,
      p_description: description,
    });
    if (error) throw error;
    return data as Channel;
  }

  async updateChannel(
    id: string,
    name: string,
    description: string,
    archived: boolean,
  ): Promise<Channel> {
    const { data, error } = await this.supabase.rpc('update_channel', {
      p_channel_id: id,
      p_name: name,
      p_description: description,
      p_archived: archived,
    });
    if (error) throw error;
    return data as Channel;
  }

  /**
   * Live inserts/updates for one channel. `onStatus` reports (re)connection so the
   * caller can backfill anything missed while offline.
   */
  channelChanges(channelId: string, onStatus: (connected: boolean) => void): Observable<Message> {
    return new Observable<Message>((subscriber) => {
      const channel = this.supabase
        .channel(`chat:${channelId}`)
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'chat_messages',
            filter: `channel_id=eq.${channelId}`,
          },
          (payload) => {
            if (payload.new && 'id' in payload.new) subscriber.next(payload.new as Message);
          },
        )
        .subscribe((status) => onStatus(status === 'SUBSCRIBED'));
      return () => void this.supabase.removeChannel(channel);
    });
  }

  /** Emits when any message in the club is posted or changed (for unread badges). */
  clubChanges(clubId: string): Observable<void> {
    return new Observable<void>((subscriber) => {
      const channel = this.supabase
        .channel(`chat-club:${clubId}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'chat_messages', filter: `club_id=eq.${clubId}` },
          () => subscriber.next(),
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'chat_channels', filter: `club_id=eq.${clubId}` },
          () => subscriber.next(),
        )
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') subscriber.next();
        });
      return () => void this.supabase.removeChannel(channel);
    });
  }
}
