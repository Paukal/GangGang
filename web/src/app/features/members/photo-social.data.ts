import { Injectable, inject } from '@angular/core';
import { SUPABASE } from '../../core/supabase';
import type { Tables } from '../../data/database.types';

export type PhotoComment = Pick<
  Tables<'profile_photo_comments'>,
  'id' | 'user_id' | 'body' | 'created_at'
>;

export interface PhotoReaction {
  user_id: string;
  emoji: string;
}

/** Emoji reactions and comments on profile photos. */
@Injectable({ providedIn: 'root' })
export class PhotoSocialData {
  private readonly supabase = inject(SUPABASE);

  async load(
    ownerId: string,
    key: string,
  ): Promise<{ reactions: PhotoReaction[]; comments: PhotoComment[] }> {
    const [reactions, comments] = await Promise.all([
      this.supabase
        .from('profile_photo_reactions')
        .select('user_id, emoji')
        .eq('owner_id', ownerId)
        .eq('photo_key', key),
      this.supabase
        .from('profile_photo_comments')
        .select('id, user_id, body, created_at')
        .eq('owner_id', ownerId)
        .eq('photo_key', key)
        .order('created_at'),
    ]);
    if (reactions.error) throw reactions.error;
    if (comments.error) throw comments.error;
    return { reactions: reactions.data, comments: comments.data };
  }

  /** My reaction to someone's current photo; null removes it. */
  async react(ownerId: string, emoji: string | null): Promise<void> {
    const { error } = await this.supabase.rpc('set_photo_reaction', {
      p_owner_id: ownerId,
      // An empty string clears it (the server treats blank as null).
      p_emoji: emoji ?? '',
    });
    if (error) throw error;
  }

  async comment(ownerId: string, body: string): Promise<PhotoComment> {
    const { data, error } = await this.supabase.rpc('add_photo_comment', {
      p_owner_id: ownerId,
      p_body: body,
    });
    if (error) throw error;
    return data as PhotoComment;
  }

  async deleteComment(id: string): Promise<void> {
    const { error } = await this.supabase.rpc('delete_photo_comment', { p_comment_id: id });
    if (error) throw error;
  }
}
