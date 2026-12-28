import { chatNow, syncChatClock } from './chat-clock';
import { containsChatKey, isEncryptedText, KEY_PREFIX } from './encrypted-text';
import { Injectable, inject } from '@angular/core';
import { resizeImage } from '../profile/resize-image';
import { Observable, Subject } from 'rxjs';
import { SUPABASE } from '../../core/supabase';
import type { Json, Tables } from '../../data/database.types';

export interface GambleQuestion {
  question: string;
  option_a: string;
  option_b: string;
}
export interface Gamble extends GambleQuestion {
  message_id: string;
  created_by: string | null;
}
export interface GambleBet {
  message_id: string;
  user_id: string;
  choice: number;
  stake: number;
  won: boolean;
  /** Points won or lost: 1 for a bet of 1-5, 2 for 6-10, … */
  payout: number;
}

/** A suspended tab may still show the previous account after another tab signs in. */
export class ChatSessionChanged extends Error {
  constructor() {
    super('Your account changed. Reopen this chat to send.');
  }
}

export class ChatRetryExpired extends Error {
  constructor() {
    super('Retry expired. Start a new message to send again.');
  }
}

export type Channel = Tables<'chat_channels'>;
/** A chat message (without the server-only `message_preview` helper the types list). */
export type Message = Omit<Tables<'chat_messages'>, 'message_preview'>;
export interface ScheduledMessage {
  id: string;
  body: string;
  send_at: string;
}
/** A message found by search. */
export interface SearchHit {
  id: string;
  channel_id: string;
  sender_id: string | null;
  body: string;
  created_at: string;
}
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
  kind: 'public' | 'announcements' | 'direct';
  position: number;
  is_archived: boolean;
  /** 'members' = only picked members (and admins) see it. */
  visibility: 'everyone' | 'members';
  /** Temporary channels are deleted at this time. */
  expires_at: string | null;
  /** Meet: emptied when a new organizer turn starts. */
  clears_each_turn: boolean;
  created_by: string | null;
  /** Channel photo in the avatars bucket. */
  photo_path: string | null;
  /** Picked for a private channel (admins see private channels without being picked). */
  is_member: boolean;
  /** Private chats: the other person. */
  peer_id: string | null;
  muted: boolean;
  unread: number;
  last_message: {
    body: string;
    kind: 'user' | 'system';
    created_at: string;
    deleted: boolean;
    sender_first_name: string | null;
    sender_id?: string | null;
    /** Photo or video message (body may be empty). */
    media?: 'photo' | 'video' | 'audio' | 'location' | 'gift' | null;
    /** Who has read up to this message (not you, not its author). */
    seen_by?: string[];
  } | null;
  /** Private chats: the newest reaction, if any. */
  last_reaction?: {
    emoji: string;
    user_id: string;
    at: string;
    /** On a message you wrote. */
    on_mine: boolean;
    /** On a message the reactor wrote themselves. */
    own_message?: boolean;
  } | null;
}

export const PAGE_SIZE = 40;

export interface ReadState {
  user_id: string;
  last_read_at: string;
}

/** The club's own channels: always for everyone and permanent. */
export const PROTECTED_CHANNELS = ['general', 'weekly', 'announcements'];

export function isProtectedChannel(c: Pick<Channel, 'slug' | 'kind'>): boolean {
  return c.kind === 'announcements' || PROTECTED_CHANNELS.includes(c.slug);
}

/** "Deletes in 3 days" / "Deletes in 5 h" for a temporary channel, or null. */
export function expiryLabel(expiresAt: string | null, now = Date.now()): string | null {
  if (!expiresAt) return null;
  const ms = Date.parse(expiresAt) - now;
  const days = Math.ceil(ms / 86_400_000);
  if (days > 1) return `Deletes in ${days} days`;
  return `Deletes in ${Math.max(1, Math.ceil(ms / 3_600_000))} h`;
}

/** Days until expiry, rounded up (at least 1). */
export function daysLeft(expiresAt: string, now = Date.now()): number {
  return Math.max(1, Math.ceil((Date.parse(expiresAt) - now) / 86_400_000));
}

/** A photo or short video attached to a message (stored in the private chat-photos bucket). */
export interface ChatPhoto {
  path: string;
  w: number;
  h: number;
  /** Videos (up to 5 s, `poster` is a small inline frame) and voice messages (`peaks`). */
  kind?: 'video' | 'audio';
  duration?: number;
  poster?: string;
  peaks?: string;
}

export function photosOf(m: Pick<Message, 'photos'>): ChatPhoto[] {
  return Array.isArray(m.photos) ? (m.photos as unknown as ChatPhoto[]) : [];
}

/** Live "someone is typing" signals for one channel (nothing is stored). */
export interface TypingLink {
  /** User ids of others as they type. */
  readonly typing$: Observable<string>;
  /** Tell the others I'm typing (call at most every couple of seconds). */
  send(): void;
  close(): void;
}

import { dismissChatNotifications } from '../../shared/push/chat-notifications';
@Injectable({ providedIn: 'root' })
export class ChatData {
  private readonly supabase = inject(SUPABASE);

  async overview(clubId: string): Promise<ChannelOverview[]> {
    const { data, error } = await this.supabase.rpc('chat_overview', { p_club_id: clubId });
    if (error) throw error;
    return (data ?? []) as unknown as ChannelOverview[];
  }

  refreshClock(): Promise<void> {
    return syncChatClock(this.supabase);
  }

  async channelBySlug(clubId: string, slug: string): Promise<Channel | null> {
    const [{ data, error }] = await Promise.all([
      this.supabase
        .from('chat_channels')
        .select('*')
        .eq('club_id', clubId)
        .eq('slug', slug)
        .maybeSingle(),
      this.refreshClock(),
    ]);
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

  /** Pinned messages of a chat, newest pin first (at most 5). */
  /** When I last read this chat (null = never opened it). */
  async myReadAt(channelId: string, userId: string): Promise<string | null> {
    const { data } = await this.supabase
      .from('chat_read_states')
      .select('last_read_at')
      .eq('channel_id', channelId)
      .eq('user_id', userId)
      .maybeSingle();
    return data?.last_read_at ?? null;
  }

  /** Who has played the voice messages in this chat: message id → user ids. */
  async voicePlays(channelId: string): Promise<Map<string, Set<string>>> {
    const { data, error } = await this.supabase
      .from('chat_voice_plays')
      .select('message_id, user_id')
      .eq('channel_id', channelId);
    if (error) throw error;
    const out = new Map<string, Set<string>>();
    for (const r of data) {
      const set = out.get(r.message_id) ?? new Set<string>();
      set.add(r.user_id);
      out.set(r.message_id, set);
    }
    return out;
  }

  async markVoicePlayed(messageId: string): Promise<void> {
    const { error } = await this.supabase.rpc('mark_voice_played', { p_message_id: messageId });
    if (error) throw error;
  }

  /** Earlier versions of an edited message, oldest first. */
  async editHistory(messageId: string): Promise<{ body: string; edited_at: string }[]> {
    const { data, error } = await this.supabase
      .from('chat_message_edits')
      .select('body, edited_at')
      .eq('message_id', messageId)
      .order('edited_at');
    if (error) throw error;
    return data;
  }

  /**
   * Who last edited someone else's message, per message. The database hides these from the
   * message's author (admins see all), so authors never get rows for their own messages.
   */
  async othersEdits(ids: string[]): Promise<Map<string, { editor: string; at: string }>> {
    const out = new Map<string, { editor: string; at: string }>();
    if (!ids.length) return out;
    const { data, error } = await this.supabase
      .from('chat_message_edits')
      .select('message_id, editor_id, edited_at')
      .in('message_id', ids)
      .not('editor_id', 'is', null)
      .order('edited_at');
    if (error) throw error;
    for (const r of data)
      if (r.editor_id) out.set(r.message_id, { editor: r.editor_id, at: r.edited_at });
    return out;
  }

  /** My messages waiting to be sent in this chat, soonest first. */
  async scheduled(channelId: string, senderId: string): Promise<ScheduledMessage[]> {
    const authorization = await this.senderAuthorization(senderId);
    const { data, error } = await this.supabase
      .from('chat_scheduled_messages')
      .select('id, body, send_at')
      .eq('channel_id', channelId)
      .eq('user_id', senderId)
      .eq('status', 'pending')
      .order('send_at')
      .setHeader('Authorization', authorization);
    if (error) throw error;
    return data;
  }

  async schedule(
    senderId: string,
    channelId: string,
    body: string,
    sendAt: Date,
    mentions: string[],
  ): Promise<void> {
    if (containsChatKey(body) || isEncryptedText(body))
      throw new Error('Cannot schedule keys or encrypted text.');
    const authorization = await this.senderAuthorization(senderId);
    const { error } = await this.supabase
      .rpc('schedule_message', {
        p_channel_id: channelId,
        p_body: body,
        p_send_at: sendAt.toISOString(),
        p_mentions: mentions,
      })
      .setHeader('Authorization', authorization);
    if (error) throw error;
  }

  async cancelScheduled(id: string, senderId: string): Promise<void> {
    const authorization = await this.senderAuthorization(senderId);
    const { error } = await this.supabase
      .rpc('cancel_scheduled_message', { p_id: id })
      .setHeader('Authorization', authorization);
    if (error) throw error;
  }

  async pinned(channelId: string): Promise<Message[]> {
    const { data, error } = await this.supabase
      .from('chat_messages')
      .select('*')
      .eq('channel_id', channelId)
      .not('pinned_at', 'is', null)
      .is('deleted_at', null)
      .order('pinned_at', { ascending: false })
      .limit(5);
    if (error) throw error;
    return data;
  }

  async setPin(messageId: string, pinned: boolean): Promise<void> {
    const { error } = await this.supabase.rpc('set_message_pin', {
      p_message_id: messageId,
      p_pinned: pinned,
    });
    if (error) throw error;
  }

  /** Messages containing `query` (at least 2 characters), newest first, max 50. */
  async search(clubId: string, query: string, channelId?: string | null): Promise<SearchHit[]> {
    // Search runs as the user types, before a transfer code is complete.
    if (query.includes(KEY_PREFIX)) return [];
    const { data, error } = await this.supabase.rpc('search_messages', {
      p_club_id: clubId,
      p_query: query,
      ...(channelId ? { p_channel_id: channelId } : {}),
    });
    if (error) throw error;
    return ((data ?? []) as SearchHit[]).filter((hit) => !isEncryptedText(hit.body));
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

  // Check the persisted session, then pin this request to that same token. A subsequent
  // cross-tab sign-in cannot change the sender between the check and the SDK's fetch.
  private async senderAuthorization(senderId: string): Promise<string> {
    const {
      data: { session },
      error,
    } = await this.supabase.auth.getSession();
    if (error || !session?.access_token || session.user.id !== senderId) {
      throw new ChatSessionChanged();
    }
    return `Bearer ${session.access_token}`;
  }

  async send(
    senderId: string,
    channelId: string,
    body: string,
    clientId: string,
    photos: ChatPhoto[] = [],
    mentions: string[] = [],
    forwarded = false,
    replyTo: string | null = null,
    /** Self-destructing: seconds until it's deleted for everyone (60, 300, 3600, 86400). */
    expiresIn: number | null = null,
    deadline?: number,
    /** Hidden (view once, 5 s) or wrapped as a present. */
    wrap: { viewOnce?: boolean; gift?: boolean } = {},
  ): Promise<Message> {
    if (containsChatKey(body)) throw new Error('Share keys outside GangGang.');
    const authorization = await this.senderAuthorization(senderId);
    const args = {
      p_channel_id: channelId,
      p_body: body,
      p_client_id: clientId,
      p_photos: photos as unknown as Json,
      p_mentions: mentions,
      p_forwarded: forwarded,
      p_reply_to: replyTo ?? undefined,
      ...(expiresIn ? { p_expires_in: expiresIn } : {}),
      ...(wrap.viewOnce ? { p_view_once: true } : {}),
      ...(wrap.gift ? { p_gift: true } : {}),
    };
    // Never fall back to the legacy RPC for an envelope or timed request. The
    // deadline-aware RPC is installed after the generic notification previews.
    if (deadline === undefined && (expiresIn || isEncryptedText(body))) {
      throw new Error('Missing send deadline.');
    }
    if (deadline !== undefined && !(deadline > chatNow())) throw new ChatRetryExpired();
    const request =
      deadline === undefined
        ? this.supabase.rpc('send_message', args)
        : this.supabase.rpc('send_message_before', {
            ...args,
            p_deadline: new Date(deadline).toISOString(),
          });
    const { data, error } = await request.setHeader('Authorization', authorization);
    if (error?.code === 'P7501') throw new ChatRetryExpired();
    if (error) throw error;
    return data as Message;
  }

  /** Messages replied to that aren't loaded (older than the loaded page). */
  async byIds(channelId: string, ids: string[]): Promise<Message[]> {
    if (!ids.length) return [];
    const { data, error } = await this.supabase
      .from('chat_messages')
      .select('*')
      .eq('channel_id', channelId)
      .in('id', ids);
    if (error) throw error;
    return data;
  }

  /** A location: liveMinutes null = this spot only; 15 or 60 = live (the app moves the pin). */
  async sendLocation(
    senderId: string,
    channelId: string,
    pos: { lat: number; lng: number; acc: number },
    liveMinutes: 15 | 60 | null,
    clientId: string,
    forwarded = false,
  ): Promise<Message> {
    const authorization = await this.senderAuthorization(senderId);
    const { data, error } = await this.supabase
      .rpc('send_location', {
        p_channel_id: channelId,
        p_lat: pos.lat,
        p_lng: pos.lng,
        p_accuracy: pos.acc,
        p_live_minutes: liveMinutes ?? undefined,
        p_client_id: clientId,
        p_forwarded: forwarded,
      })
      .setHeader('Authorization', authorization);
    if (error) throw error;
    return data as Message;
  }

  async updateLiveLocation(
    messageId: string,
    pos: { lat: number; lng: number; acc: number },
  ): Promise<void> {
    const { error } = await this.supabase.rpc('update_live_location', {
      p_message_id: messageId,
      p_lat: pos.lat,
      p_lng: pos.lng,
      p_accuracy: pos.acc,
    });
    if (error) throw error;
  }

  async stopLiveLocation(messageId: string): Promise<void> {
    const { error } = await this.supabase.rpc('stop_live_location', { p_message_id: messageId });
    if (error) throw error;
  }

  /** My live shares that are still running (normally at most one). */
  async myLiveShares(userId: string): Promise<{ id: string; live_until: string }[]> {
    const { data, error } = await this.supabase
      .from('chat_messages')
      .select('id, live_until')
      .eq('sender_id', userId)
      .gt('live_until', new Date().toISOString())
      .is('deleted_at', null);
    if (error) throw error;
    return (data ?? []).filter((r): r is { id: string; live_until: string } => !!r.live_until);
  }

  /** One emoji at size 1–3 (held quick-emoji button). */
  async sendBigEmoji(
    senderId: string,
    channelId: string,
    emoji: string,
    size: number,
    clientId: string,
  ): Promise<Message> {
    const authorization = await this.senderAuthorization(senderId);
    const { data, error } = await this.supabase
      .rpc('send_big_emoji', {
        p_channel_id: channelId,
        p_emoji: emoji,
        p_size: size,
        p_client_id: clientId,
      })
      .setHeader('Authorization', authorization);
    if (error) throw error;
    return data as Message;
  }

  /** Admins: deletes every message (and its files) in the Announcements chat. */
  async clearChannel(channelId: string): Promise<number> {
    const { data, error } = await this.supabase.rpc('clear_channel', { p_channel_id: channelId });
    if (error) throw error;
    return data ?? 0;
  }

  /**
   * Sets a channel's photo: uploads it into my avatars folder (fellow members can read it),
   * then the database checks I may change it. Removes the old file when it was mine.
   */
  async setChannelPhoto(
    channel: Channel,
    userId: string,
    file: File | null,
  ): Promise<string | null> {
    let path: string | null = null;
    if (file) {
      const blob = await resizeImage(file, 512);
      const ext = blob.type === 'image/webp' ? 'webp' : 'jpg';
      path = `${userId}/channel-${channel.id}-${Date.now()}.${ext}`;
      const { error } = await this.supabase.storage
        .from('avatars')
        .upload(path, blob, { contentType: blob.type, upsert: false });
      if (error) throw error;
    }
    const { error } = await this.supabase.rpc('set_channel_photo', {
      p_channel_id: channel.id,
      p_path: path as string,
    });
    if (error) {
      if (path) await this.supabase.storage.from('avatars').remove([path]);
      throw error;
    }
    const old = channel.photo_path;
    if (old?.startsWith(`${userId}/`)) await this.supabase.storage.from('avatars').remove([old]);
    return path;
  }

  /**
   * Sets a chat's wallpaper photo for everyone in it (null removes it). Same storage as
   * channel photos; removes the old file when it was mine.
   */
  async setChannelWallpaper(
    channel: Channel,
    userId: string,
    file: File | null,
  ): Promise<string | null> {
    let path: string | null = null;
    if (file) {
      const blob = await resizeImage(file, 1600);
      const ext = blob.type === 'image/webp' ? 'webp' : 'jpg';
      path = `${userId}/wall-${channel.id}-${Date.now()}.${ext}`;
      const { error } = await this.supabase.storage
        .from('avatars')
        .upload(path, blob, { contentType: blob.type, upsert: false });
      if (error) throw error;
    }
    const { error } = await this.supabase.rpc('set_channel_wallpaper', {
      p_channel_id: channel.id,
      p_path: path as string,
    });
    if (error) {
      if (path) await this.supabase.storage.from('avatars').remove([path]);
      throw error;
    }
    const old = channel.wallpaper_path;
    if (old?.startsWith(`${userId}/`)) await this.supabase.storage.from('avatars').remove([old]);
    return path;
  }

  /** Uploads a shrunk photo into my folder for this channel; returns its path. */
  async uploadPhoto(
    clubId: string,
    channelId: string,
    userId: string,
    blob: Blob,
    ext: string,
  ): Promise<string> {
    // Photos and short videos share the bucket; its allowed types are checked on upload.
    const path = `${clubId}/${channelId}/${userId}/${crypto.randomUUID()}.${ext}`;
    const { error } = await this.supabase.storage
      .from('chat-photos')
      .upload(path, blob, { contentType: blob.type, upsert: false });
    if (error) throw error;
    return path;
  }

  /** Deletes my own uploaded photos (e.g. after deleting the message). */
  async removePhotos(paths: string[]): Promise<void> {
    if (!paths.length) return;
    const { error } = await this.supabase.storage.from('chat-photos').remove(paths);
    if (error) throw error;
  }

  /** Messages with photos in a channel, newest first (Channel ⋮ → Media). */
  async channelPhotos(
    channelId: string,
    limit: number,
    before?: string,
    me?: string,
  ): Promise<{ created_at: string; photos: ChatPhoto[] }[]> {
    let q = this.supabase
      .from('chat_messages')
      .select('id, sender_id, gift, created_at, photos')
      .eq('channel_id', channelId)
      .is('deleted_at', null)
      .eq('view_once', false)
      .neq('photos', '[]')
      .order('created_at', { ascending: false })
      .limit(limit);
    if (before) q = q.lt('created_at', before);
    const { data, error } = await q;
    if (error) throw error;
    const rows = data ?? [];
    // Gamble surprises stay out until you've bet on them (or opened them for free).
    const giftIds = rows.filter((m) => m.gift && m.sender_id !== me).map((m) => m.id);
    let locked = new Set<string>();
    if (giftIds.length && me) {
      const [gambles, bets, opens] = await Promise.all([
        this.gambles(giftIds),
        this.myBets(giftIds, me),
        this.myFreeOpens(giftIds, me),
      ]);
      locked = new Set(
        [...gambles.values()]
          .filter((g) => g.created_by !== me && !bets.has(g.message_id) && !opens.has(g.message_id))
          .map((g) => g.message_id),
      );
    }
    // Locked rows stay (empty) so paging by created_at still works.
    return rows.map((m) => ({
      created_at: m.created_at,
      photos: locked.has(m.id) ? [] : photosOf(m),
    }));
  }

  private readonly photoUrls = new Map<string, { url: Promise<string | null>; expires: number }>();

  /** Signed URL for a chat photo, cached for most of its lifetime. */
  photoUrl(path: string): Promise<string | null> {
    const hit = this.photoUrls.get(path);
    if (hit && hit.expires > Date.now()) return hit.url;
    const ttl = 60 * 60 * 12;
    const url = this.supabase.storage
      .from('chat-photos')
      .createSignedUrl(path, ttl)
      .then(({ data }) => data?.signedUrl ?? null);
    this.photoUrls.set(path, { url, expires: Date.now() + (ttl - 600) * 1000 });
    return url;
  }

  /** A just-opened hidden photo, loaded once into memory (the link works for one minute). */
  async hiddenPhotoBlob(path: string): Promise<string | null> {
    const { data } = await this.supabase.storage.from('chat-photos').createSignedUrl(path, 60);
    if (!data?.signedUrl) return null;
    const res = await fetch(data.signedUrl);
    if (!res.ok) return null;
    return URL.createObjectURL(await res.blob());
  }

  /** Typing indicator on a private Realtime topic (club members only, see migration). */
  typing(channelId: string, myId: string): TypingLink {
    const subject = new Subject<string>();
    const channel = this.supabase.channel(`typing:${channelId}`, {
      config: { private: true, broadcast: { self: false } },
    });
    channel
      .on('broadcast', { event: 'typing' }, ({ payload }) => {
        const uid = (payload as { user_id?: string } | undefined)?.user_id;
        if (uid && uid !== myId) subject.next(uid);
      })
      .subscribe();
    return {
      typing$: subject.asObservable(),
      send: () =>
        void channel.send({ type: 'broadcast', event: 'typing', payload: { user_id: myId } }),
      close: () => {
        subject.complete();
        void this.supabase.removeChannel(channel);
      },
    };
  }

  async edit(senderId: string, id: string, body: string): Promise<Message> {
    if (containsChatKey(body)) throw new Error('Share keys outside GangGang.');
    const authorization = await this.senderAuthorization(senderId);
    const { data, error } = await this.supabase
      .rpc('edit_message', {
        p_message_id: id,
        p_body: body,
      })
      .setHeader('Authorization', authorization);
    if (error) throw error;
    return data as Message;
  }

  /** Opens a hidden photo (once): its photos, which can be loaded for the next 2 minutes. */
  async openHidden(id: string): Promise<ChatPhoto[]> {
    const { data, error } = await this.supabase.rpc('open_hidden_photo', { p_message_id: id });
    if (error) throw error;
    return (data ?? []) as unknown as ChatPhoto[];
  }

  /** Gamble surprises (question + red/black options) for these messages. */
  async gambles(ids: string[]): Promise<Map<string, Gamble>> {
    const out = new Map<string, Gamble>();
    if (!ids.length) return out;
    const { data, error } = await this.supabase
      .from('chat_gambles')
      .select('message_id, question, option_a, option_b, created_by')
      .in('message_id', ids);
    if (error) throw error;
    for (const g of data) out.set(g.message_id, g);
    return out;
  }

  /** My bets on these gambles (the poster also gets everyone's; we keep just mine). */
  async myBets(ids: string[], me: string): Promise<Map<string, GambleBet>> {
    const out = new Map<string, GambleBet>();
    if (!ids.length) return out;
    const { data, error } = await this.supabase
      .from('chat_gamble_bets')
      .select('message_id, user_id, choice, stake, won, payout')
      .in('message_id', ids)
      .eq('user_id', me);
    if (error) throw error;
    for (const b of data) out.set(b.message_id, b);
    return out;
  }

  /** Gambles I opened for free (with 0 points to bet). */
  async myFreeOpens(ids: string[], me: string): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const { data, error } = await this.supabase
      .from('chat_gamble_opens')
      .select('message_id')
      .in('message_id', ids)
      .eq('user_id', me);
    if (error) throw error;
    return new Set(data.map((o) => o.message_id));
  }

  /** Opens a gamble without betting; the server allows it only with 0 points. */
  async openGambleFree(id: string): Promise<void> {
    const { error } = await this.supabase.rpc('open_gamble_free', { p_message_id: id });
    if (error) throw error;
  }

  /** How many people bet on each gamble (no results). */
  async betCounts(ids: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (!ids.length) return out;
    const { data, error } = await this.supabase.rpc('gamble_bet_counts', { p_message_ids: ids });
    if (error) throw error;
    for (const r of data ?? []) out.set(r.message_id, r.bets);
    return out;
  }

  /** Everyone's bets on a gamble (once I bet, opened, sent or set it). */
  async allBets(id: string): Promise<GambleBet[]> {
    const { data, error } = await this.supabase
      .from('chat_gamble_bets')
      .select('message_id, user_id, choice, stake, won, payout')
      .eq('message_id', id)
      .order('created_at');
    if (error) throw error;
    return data;
  }

  /** The right option (1 or 2), for whoever set the gamble; null for everyone else. */
  async gambleAnswer(id: string): Promise<number | null> {
    const { data, error } = await this.supabase.rpc('gamble_answer', { p_message_id: id });
    if (error) throw error;
    return (data as number | null) ?? null;
  }

  async placeBet(id: string, choice: 1 | 2, stake: number): Promise<GambleBet> {
    const { data, error } = await this.supabase.rpc('place_gamble_bet', {
      p_message_id: id,
      p_choice: choice,
      p_stake: stake,
    });
    if (error) throw error;
    return data as unknown as GambleBet;
  }

  /** The admin's question if my next photo in this chat must be a gamble surprise. */
  async myGambleTurn(channelId: string): Promise<GambleQuestion | null> {
    const { data, error } = await this.supabase.rpc('my_gamble_turn', { p_channel_id: channelId });
    if (error) throw error;
    return (data as GambleQuestion[] | null)?.[0] ?? null;
  }

  async sendGamble(
    senderId: string,
    channelId: string,
    clientId: string,
    photos: ChatPhoto[],
    g: GambleQuestion & { correct: 1 | 2 },
    replyTo: string | null,
  ): Promise<Message> {
    const authorization = await this.senderAuthorization(senderId);
    const { data, error } = await this.supabase
      .rpc('send_gamble', {
        p_channel_id: channelId,
        p_photos: photos as unknown as Json,
        p_question: g.question,
        p_option_a: g.option_a,
        p_option_b: g.option_b,
        p_correct: g.correct,
        p_client_id: clientId,
        p_reply_to: replyTo ?? undefined,
      })
      .setHeader('Authorization', authorization);
    if (error) throw error;
    return data as Message;
  }

  /** Admin: turn a photo into a gamble surprise. */
  async setGamble(id: string, g: GambleQuestion & { correct: 1 | 2 }): Promise<void> {
    const { error } = await this.supabase.rpc('set_message_gamble', {
      p_message_id: id,
      p_question: g.question,
      p_option_a: g.option_a,
      p_option_b: g.option_b,
      p_correct: g.correct,
    });
    if (error) throw error;
  }

  /** Admin: wrap a photo message as a present, or unwrap it. */
  async setGift(id: string, gift: boolean): Promise<void> {
    const { error } = await this.supabase.rpc('set_message_gift', {
      p_message_id: id,
      p_gift: gift,
    });
    if (error) throw error;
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

  /** Show a channel as unread for me until I open it again. */
  async markUnread(channelId: string): Promise<void> {
    const { error } = await this.supabase.rpc('mark_channel_unread', { p_channel_id: channelId });
    if (error) throw error;
  }

  /** When each person last read the channel (for "seen by"). */
  async readStates(channelId: string): Promise<ReadState[]> {
    const { data, error } = await this.supabase
      .from('chat_read_states')
      .select('user_id, last_read_at')
      .eq('channel_id', channelId);
    if (error) throw error;
    return data;
  }

  /** Live read-state changes in a channel. */
  readStateChanges(channelId: string): Observable<ReadState> {
    return new Observable<ReadState>((subscriber) => {
      const channel = this.supabase
        .channel(`chat-reads:${channelId}`)
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'chat_read_states',
            filter: `channel_id=eq.${channelId}`,
          },
          (payload) => {
            const row = payload.new as Partial<ReadState> | undefined;
            if (row?.user_id && row.last_read_at)
              subscriber.next({ user_id: row.user_id, last_read_at: row.last_read_at });
          },
        )
        .subscribe();
      return () => void this.supabase.removeChannel(channel);
    });
  }

  /** "I'm looking at this chat" (every 20 s while on screen) or "I left it". Best effort. */
  async touchChatView(channelId: string, viewing: boolean): Promise<void> {
    const { error } = await this.supabase.rpc('touch_chat_view', {
      p_channel_id: channelId,
      p_viewing: viewing,
    });
    if (error) console.warn('touch_chat_view failed', error.message);
  }

  async markRead(channelId: string, at?: string): Promise<void> {
    const { error } = await this.supabase.rpc('mark_channel_read', {
      p_channel_id: channelId,
      p_at: at,
    });
    if (error) throw error;
    // Its notifications are read now: clear them from the phone too.
    void dismissChatNotifications(channelId);
  }

  async setMuted(channelId: string, muted: boolean): Promise<void> {
    const { error } = await this.supabase.rpc('set_channel_muted', {
      p_channel_id: channelId,
      p_muted: muted,
    });
    if (error) throw error;
  }

  /** memberIds null = everyone; expiresDays null = permanent. */
  async createChannel(
    clubId: string,
    name: string,
    description: string,
    memberIds: string[] | null,
    expiresDays: number | null,
  ): Promise<Channel> {
    const { data, error } = await this.supabase.rpc('create_channel', {
      p_club_id: clubId,
      p_name: name,
      p_description: description,
      p_member_ids: memberIds ?? undefined,
      p_expires_days: expiresDays ?? undefined,
    });
    if (error) throw error;
    return data as Channel;
  }

  /** Opens (creating if needed) your private chat with another member. */
  async openDirect(clubId: string, userId: string): Promise<Channel> {
    const { data, error } = await this.supabase.rpc('open_direct_chat', {
      p_club_id: clubId,
      p_user_id: userId,
    });
    if (error) throw error;
    return data as Channel;
  }

  /** memberIds null = everyone. */
  async setChannelAccess(id: string, memberIds: string[] | null): Promise<Channel> {
    const { data, error } = await this.supabase.rpc('set_channel_access', {
      p_channel_id: id,
      // SQL null = everyone (the generated type doesn't know the argument may be null).
      p_member_ids: memberIds as string[],
    });
    if (error) throw error;
    return data as Channel;
  }

  /** days null = permanent. */
  async setChannelExpiry(id: string, days: number | null): Promise<Channel> {
    const { data, error } = await this.supabase.rpc('set_channel_expiry', {
      p_channel_id: id,
      p_days: days as number, // null = permanent
    });
    if (error) throw error;
    return data as Channel;
  }

  /** Picked members of a private channel. */
  async channelMemberIds(id: string): Promise<string[]> {
    const { data, error } = await this.supabase
      .from('chat_channel_members')
      .select('user_id')
      .eq('channel_id', id)
      .eq('is_member', true);
    if (error) throw error;
    return data.map((r) => r.user_id);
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
        // Reactions: private chat previews can say "Reacted 😂 to your message".
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'chat_reactions', filter: `club_id=eq.${clubId}` },
          () => subscriber.next(),
        )
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') subscriber.next();
        });
      return () => void this.supabase.removeChannel(channel);
    });
  }
}
