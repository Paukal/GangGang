import { Injectable, inject } from '@angular/core';
import { AuthService } from '../../core/auth.service';
import { ClubService } from '../../core/club.service';
import { AvailabilityData } from '../availability/availability.data';
import { RotationData } from '../rotation/rotation.data';
import type { ClubEvent } from './events.model';

/** Who may create events, for UX only; the database enforces the same rules. */
export interface CreateScope {
  /** Admins: any category, any date. */
  admin: boolean;
  /** Monday of the week the user organizes (non-Monthly-Table events only), if any. */
  organizerWeek: string | null;
}

@Injectable({ providedIn: 'root' })
export class EventAccess {
  private readonly club = inject(ClubService);
  private readonly auth = inject(AuthService);
  private readonly availability = inject(AvailabilityData);
  private readonly rotation = inject(RotationData);

  async createScope(): Promise<CreateScope> {
    const clubId = this.club.clubId();
    const admin = this.club.isAdmin();
    if (!clubId || this.club.membership()?.status !== 'active')
      return { admin, organizerWeek: null };
    const week = await this.availability.ensureCurrentWeek(clubId);
    const assignment = await this.rotation.assignmentForWeek(week.id);
    const mine = assignment && assignment.user_id === this.auth.user()?.id;
    return { admin, organizerWeek: mine ? week.week_start : null };
  }

  canManage(e: Pick<ClubEvent, 'organizer_id' | 'host_id'>): boolean {
    const me = this.auth.user()?.id;
    return this.club.isAdmin() || (!!me && (e.organizer_id === me || e.host_id === me));
  }
}
