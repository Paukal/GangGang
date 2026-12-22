import { Injectable, inject } from '@angular/core';
import { SUPABASE } from '../../core/supabase';
import type { Tables } from '../../data/database.types';
import {
  addDays,
  formatDateRange,
  formatUntil,
  isoWeekday,
  localDate,
} from '../../shared/time/club-time';

type ProfileBits = Pick<
  Tables<'profiles'>,
  'first_name' | 'last_name' | 'nickname' | 'email' | 'avatar_path' | 'avatar_url'
>;

export type RotationEntry = Tables<'organizer_rotation'> & { profile: ProfileBits };
export type Assignment = Tables<'organizer_assignments'> & {
  week: Pick<Tables<'weeks'>, 'week_start' | 'closes_at'>;
  profile: ProfileBits;
};
export type TurnUnit = 'day' | 'week';
export interface TurnSettings {
  turn_unit: TurnUnit;
  turn_length: number;
}
type TurnDates = { starts_on: string; ends_on: string };

/** A turn that is exactly one Monday–Sunday week. */
export function isWeekTurn(t: TurnDates): boolean {
  return isoWeekday(t.starts_on) === 1 && addDays(t.starts_on, 6) === t.ends_on;
}

/** "this week" for a plain week turn running now, otherwise "21 – 23 Dec 2026". */
export function turnText(t: TurnDates, today = localDate()): string {
  return isWeekTurn(t) && t.starts_on <= today && t.ends_on >= today
    ? 'this week'
    : formatDateRange(t.starts_on, t.ends_on);
}

/** "Organizer this week", or "Organizer until Thu" for other turn lengths. */
export function organizerTitle(t: TurnDates | null): string {
  if (!t || isWeekTurn(t)) return 'Organizer this week';
  return `Organizer until ${formatUntil(t.ends_on)}`;
}

/** "Can you organize this week?" waiting for my answer. */
export interface OrganizerOffer {
  week_id: string;
  /** The turn it's about. */
  assignment_id: string;
  starts_on: string;
  ends_on: string;
  /** Who can't organize. */
  from_user_id: string | null;
}
/** Home: am I falling behind, can I volunteer, and my offer's status this week. */
export interface VolunteerState {
  behind: boolean;
  can_volunteer: boolean;
  request: 'pending' | 'approved' | 'declined' | 'expired' | null;
}
export interface PreviewEntry {
  /** The turn's first day. */
  week_start: string;
  ends_on: string;
  user_id: string;
  assigned: boolean;
}

const PROFILE = 'first_name, last_name, nickname, email, avatar_path, avatar_url';

@Injectable({ providedIn: 'root' })
export class RotationData {
  private readonly supabase = inject(SUPABASE);

  async rotation(clubId: string): Promise<RotationEntry[]> {
    const { data, error } = await this.supabase
      .from('organizer_rotation')
      .select(`*, profile:profiles(${PROFILE})`)
      .eq('club_id', clubId)
      .order('position');
    if (error) throw error;
    return data as unknown as RotationEntry[];
  }

  /** The organizer turn running today. */
  async currentTurn(clubId: string): Promise<Assignment | null> {
    const today = localDate();
    const { data, error } = await this.supabase
      .from('organizer_assignments')
      .select(
        `*, week:weeks(week_start, closes_at), profile:profiles!organizer_assignments_user_id_fkey(${PROFILE})`,
      )
      .eq('club_id', clubId)
      .lte('starts_on', today)
      .gte('ends_on', today)
      .order('starts_on', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    return data as unknown as Assignment | null;
  }

  async turnSettings(clubId: string): Promise<TurnSettings> {
    const { data, error } = await this.supabase
      .from('club_settings')
      .select('turn_unit, turn_length')
      .eq('club_id', clubId)
      .maybeSingle();
    if (error) throw error;
    return (data as TurnSettings | null) ?? { turn_unit: 'week', turn_length: 1 };
  }

  /** Admin: how long each turn lasts (from the next turn on). */
  async setTurnLength(clubId: string, unit: TurnUnit, length: number): Promise<void> {
    const { error } = await this.supabase.rpc('set_turn_length', {
      p_club_id: clubId,
      p_unit: unit,
      p_length: length,
    });
    if (error) throw error;
  }

  /** Most recent first. */
  async history(clubId: string, limit = 20): Promise<Assignment[]> {
    const { data, error } = await this.supabase
      .from('organizer_assignments')
      .select(
        `*, week:weeks!inner(week_start, closes_at), profile:profiles!organizer_assignments_user_id_fkey(${PROFILE})`,
      )
      .eq('club_id', clubId)
      .lte('starts_on', localDate())
      .order('starts_on', { ascending: false })
      .limit(limit);
    if (error) throw error;
    return data as unknown as Assignment[];
  }

  async preview(clubId: string, count = 4): Promise<PreviewEntry[]> {
    const { data, error } = await this.supabase.rpc('preview_rotation', {
      p_club_id: clubId,
      p_count: count,
    });
    if (error) throw error;
    return data;
  }

  /** The RPCs below take a turn id (older app versions passed a week id). */
  async requestReplacement(turnId: string, note: string): Promise<void> {
    const { error } = await this.supabase.rpc('request_organizer_replacement', {
      p_week_id: turnId,
      p_note: note,
    });
    if (error) throw error;
  }

  /** Questions asking me to take over a week. */
  async myOffers(userId: string): Promise<OrganizerOffer[]> {
    const { data, error } = await this.supabase
      .from('organizer_offers')
      .select(
        'week_id, assignment_id, turn:organizer_assignments!organizer_offers_assignment_id_fkey(starts_on, ends_on, skipped_by)',
      )
      .eq('user_id', userId)
      .eq('status', 'offered');
    if (error) throw error;
    type Turn = { starts_on: string; ends_on: string; skipped_by: string | null };
    type Row = { week_id: string; assignment_id: string; turn: Turn | Turn[] | null };
    return (data as unknown as Row[]).map((r) => {
      const t = Array.isArray(r.turn) ? r.turn[0] : r.turn;
      return {
        week_id: r.week_id,
        assignment_id: r.assignment_id,
        starts_on: t?.starts_on ?? '',
        ends_on: t?.ends_on ?? '',
        from_user_id: t?.skipped_by ?? null,
      };
    });
  }

  async respondOffer(turnId: string, accept: boolean): Promise<void> {
    const { error } = await this.supabase.rpc('respond_organizer_offer', {
      p_week_id: turnId,
      p_accept: accept,
    });
    if (error) throw error;
  }

  async volunteerState(turnId: string): Promise<VolunteerState | null> {
    const { data, error } = await this.supabase.rpc('volunteer_state', { p_week_id: turnId });
    if (error) throw error;
    return (data as unknown as VolunteerState | null) ?? null;
  }

  /** Asks this week's organizer (in a private chat) to let me organize instead. */
  async volunteer(turnId: string): Promise<void> {
    const { error } = await this.supabase.rpc('volunteer_to_organize', { p_week_id: turnId });
    if (error) throw error;
  }

  async respondVolunteer(requestId: string, approve: boolean): Promise<void> {
    const { error } = await this.supabase.rpc('respond_volunteer_request', {
      p_request_id: requestId,
      p_approve: approve,
    });
    if (error) throw error;
  }

  async takeOver(turnId: string): Promise<void> {
    const { error } = await this.supabase.rpc('take_over_organizer', { p_week_id: turnId });
    if (error) throw error;
  }

  async override(turnId: string, userId: string): Promise<void> {
    const { error } = await this.supabase.rpc('override_organizer', {
      p_week_id: turnId,
      p_user_id: userId,
    });
    if (error) throw error;
  }

  async setOrder(clubId: string, userIds: string[]): Promise<void> {
    const { error } = await this.supabase.rpc('set_rotation_order', {
      p_club_id: clubId,
      p_user_ids: userIds,
    });
    if (error) throw error;
  }

  async setEligible(clubId: string, userId: string, eligible: boolean): Promise<void> {
    const { error } = await this.supabase
      .from('organizer_rotation')
      .update({ eligible })
      .eq('club_id', clubId)
      .eq('user_id', userId);
    if (error) throw error;
  }
}
