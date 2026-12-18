import { Injectable, inject } from '@angular/core';
import { SUPABASE } from '../../core/supabase';
import type { Tables } from '../../data/database.types';

export type Invitation = Tables<'invitations'>;
export type InvitationStatus = 'valid' | 'expired' | 'used' | 'revoked' | 'not_found';

export interface InvitationPreview {
  status: InvitationStatus;
  club_name?: string;
  inviter_first_name?: string | null;
  invited_name?: string | null;
  expires_at?: string;
}

@Injectable({ providedIn: 'root' })
export class InvitationsData {
  private readonly supabase = inject(SUPABASE);

  /** Invitations the caller created (admins: all of the club's). Newest first. */
  async list(clubId: string): Promise<Invitation[]> {
    const { data, error } = await this.supabase
      .from('invitations')
      .select('*')
      .eq('club_id', clubId)
      .order('created_at', { ascending: false })
      .limit(50);
    if (error) throw error;
    return data;
  }

  async create(clubId: string, name: string, email: string): Promise<Invitation> {
    const { data, error } = await this.supabase.rpc('create_invitation', {
      p_club_id: clubId,
      p_name: name,
      p_email: email,
    });
    if (error) throw error;
    return data as Invitation;
  }

  async revoke(id: string): Promise<void> {
    const { error } = await this.supabase.rpc('revoke_invitation', { p_invitation_id: id });
    if (error) throw error;
  }

  /** Works without signing in. */
  async preview(token: string): Promise<InvitationPreview> {
    const { data, error } = await this.supabase.rpc('get_invitation', { p_token: token });
    if (error) throw error;
    return data as unknown as InvitationPreview;
  }

  async accept(token: string): Promise<string> {
    const { data, error } = await this.supabase.rpc('accept_invitation_token', { p_token: token });
    if (error) throw error;
    return data as string;
  }
}

export function invitationStatus(i: Invitation, now = Date.now()): InvitationStatus {
  if (i.revoked_at) return 'revoked';
  if (i.accepted_at) return 'used';
  if (Date.parse(i.expires_at) <= now) return 'expired';
  return 'valid';
}

export function inviteLink(token: string): string {
  return `${location.origin}/invite/${token}`;
}

/** Opens Gmail's compose window (web, or the app on phones) with the invitation prefilled. */
export function gmailComposeUrl(opts: {
  to?: string | null;
  link: string;
  clubName: string;
  fromName: string;
}): string {
  const subject = `Join ${opts.clubName}`;
  const body =
    `Hi!\n\nI'd like to invite you to ${opts.clubName}, our club app for planning get-togethers.\n\n` +
    `Open this link and continue with your Google account:\n${opts.link}\n\n` +
    `The link works once and expires in 14 days.\n\n${opts.fromName}`;
  const params = new URLSearchParams({ view: 'cm', fs: '1', su: subject, body });
  if (opts.to) params.set('to', opts.to);
  return `https://mail.google.com/mail/?${params.toString()}`;
}
