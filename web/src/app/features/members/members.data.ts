import { Injectable, inject } from '@angular/core';
import { SUPABASE } from '../../core/supabase';
import { displayName } from '../../core/club.service';
import { AuthService } from '../../core/auth.service';
import type { Enums, Tables } from '../../data/database.types';

export type MemberRow = Pick<
  Tables<'club_members'>,
  'id' | 'user_id' | 'role' | 'status' | 'member_since'
> & {
  profile: Pick<
    Tables<'profiles'>,
    | 'first_name'
    | 'last_name'
    | 'nickname'
    | 'email'
    | 'avatar_path'
    | 'avatar_url'
    | 'last_seen_at'
  >;
};

/** A member with everything shown on their profile page. */
export type MemberDetail = MemberRow & {
  profile: MemberRow['profile'] & Pick<Tables<'profiles'>, 'birthday'>;
};

/** Club roster queries (RLS limits results to the caller's club). */
export interface GiftPhotoRule {
  gamble_every: number | null;
  gamble_question: string | null;
  gamble_option_a: string | null;
  gamble_option_b: string | null;
}

@Injectable({ providedIn: 'root' })
export class MembersData {
  private readonly supabase = inject(SUPABASE);
  private readonly auth = inject(AuthService);

  /**
   * The club's whole roster, shared by every screen for 30 s (Home, chat, stories… each asked
   * for it separately before). Concurrent calls share one request.
   */
  private cache: {
    generation: number;
    clubId: string;
    at: number;
    rows: Promise<MemberRow[]>;
  } | null = null;
  private static readonly TTL = 30_000;

  /** Members with these statuses, sorted by name. `fresh` skips the shared copy (admin pages). */
  async list(
    clubId: string,
    statuses: Enums<'member_status'>[],
    fresh = false,
  ): Promise<MemberRow[]> {
    const c = this.cache;
    const generation = this.auth.generation();
    if (
      fresh ||
      !c ||
      c.generation !== generation ||
      c.clubId !== clubId ||
      Date.now() - c.at > MembersData.TTL
    ) {
      const rows = this.fetchAll(clubId);
      this.cache = { generation, clubId, at: Date.now(), rows };
      rows.catch(() => {
        if (this.cache?.rows === rows) this.cache = null;
      });
    }
    const all = await this.cache!.rows;
    return generation === this.auth.generation()
      ? all.filter((m) => statuses.includes(m.status))
      : [];
  }

  /** Drop the shared copy after a change (nickname, admin edits). */
  invalidate(): void {
    this.cache = null;
  }

  private async fetchAll(clubId: string): Promise<MemberRow[]> {
    const { data, error } = await this.supabase
      .from('club_members')
      .select(
        'id, user_id, role, status, member_since, profile:profiles!club_members_user_id_fkey(first_name, last_name, nickname, email, avatar_path, avatar_url, last_seen_at)',
      )
      .eq('club_id', clubId);
    if (error) throw error;
    return (data as unknown as MemberRow[]).sort((a, b) =>
      displayName(a.profile).localeCompare(displayName(b.profile), 'lt'),
    );
  }

  /** One member of the club with their full profile, or null. */
  async get(clubId: string, userId: string): Promise<MemberDetail | null> {
    const { data, error } = await this.supabase
      .from('club_members')
      .select(
        'id, user_id, role, status, member_since, profile:profiles!club_members_user_id_fkey(first_name, last_name, nickname, email, avatar_path, avatar_url, last_seen_at, birthday)',
      )
      .eq('club_id', clubId)
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw error;
    return data as unknown as MemberDetail | null;
  }

  /** Admins: whether this member's channel photos always arrive as presents. */
  /** Admin: "Photos as surprises" for a member (null = off), with the gamble rule. */
  async giftPhotos(clubId: string, userId: string): Promise<GiftPhotoRule | null> {
    const { data, error } = await this.supabase
      .from('gift_photo_members')
      .select('gamble_every, gamble_question, gamble_option_a, gamble_option_b')
      .eq('club_id', clubId)
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw error;
    return data;
  }

  /** Admin: every Nth channel photo of theirs is a gamble with this question (null every = off). */
  async setGambleRule(
    clubId: string,
    userId: string,
    every: number | null,
    question?: string,
    optionA?: string,
    optionB?: string,
  ): Promise<void> {
    const { error } = await this.supabase.rpc('set_member_gamble_every', {
      p_club_id: clubId,
      p_user_id: userId,
      p_every: every as number,
      ...(every ? { p_question: question, p_option_a: optionA, p_option_b: optionB } : {}),
    });
    if (error) throw error;
  }

  /** Their 3 most used emojis (messages in group chats and reactions). */
  async topEmojis(clubId: string, userId: string): Promise<{ emoji: string; uses: number }[]> {
    const { data, error } = await this.supabase.rpc('member_top_emojis', {
      p_club_id: clubId,
      p_user_id: userId,
    });
    if (error) throw error;
    return data ?? [];
  }

  async setGiftPhotos(clubId: string, userId: string, on: boolean): Promise<void> {
    const { error } = await this.supabase.rpc('set_member_gift_photos', {
      p_club_id: clubId,
      p_user_id: userId,
      p_on: on,
    });
    if (error) throw error;
  }

  /** Anyone in the club can set or clear (null/blank) anyone's nickname. */
  async setNickname(userId: string, nickname: string | null): Promise<void> {
    const { error } = await this.supabase.rpc('set_nickname', {
      p_user_id: userId,
      p_nickname: (nickname?.trim() || null) as string,
    });
    if (error) throw error;
    this.invalidate();
  }
}
