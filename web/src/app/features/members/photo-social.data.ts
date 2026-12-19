import { Injectable, inject } from '@angular/core';
import { SUPABASE } from '../../core/supabase';
import type { Tables } from '../../data/database.types';

export type PhotoComment = Pick<
  Tables<'profile_photo_comments'>,
  'id' | 'user_id' | 'body' | 'created_at'
>;

/** Likes and comments on profile photos. */
@Injectable({ providedIn: 'root' })
export class PhotoSocialData {
  private readonly supabase = inject(SUPABASE);

  async load(ownerId: string, key: string): Promise<{ likes: string[]; comments: PhotoComment[] }> {
    const [likes, comments] = await Promise.all([
      this.supabase
        .from('profile_photo_likes')
        .select('user_id')
        .eq('owner_id', ownerId)
        .eq('photo_key', key),
      this.supabase
        .from('profile_photo_comments')
        .select('id, user_id, body, created_at')
        .eq('owner_id', ownerId)
        .eq('photo_key', key)
        .order('created_at'),
    ]);
    if (likes.error) throw likes.error;
    if (comments.error) throw comments.error;
    return { likes: likes.data.map((l) => l.user_id), comments: comments.data };
  }

  async like(ownerId: string, liked: boolean): Promise<number> {
    const { data, error } = await this.supabase.rpc('set_photo_like', {
      p_owner_id: ownerId,
      p_liked: liked,
    });
    if (error) throw error;
    return data as number;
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
