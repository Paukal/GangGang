import { Injectable, inject } from '@angular/core';
import { AuthService } from '../../core/auth.service';
import { ClubService } from '../../core/club.service';
import { RotationData } from '../rotation/rotation.data';
import type { ClubEvent } from './events.model';

/** Who may create events, for UX only; the database enforces the same rules. */
export interface CreateScope {
  /** Admins: any category, any date. */
  admin: boolean;
  /** First and last day of the turn the user organizes now, if any. */
  organizerFrom: string | null;
  organizerTo: string | null;
}

@Injectable({ providedIn: 'root' })
export class EventAccess {
  private readonly club = inject(ClubService);
  private readonly auth = inject(AuthService);
  private readonly rotation = inject(RotationData);

  async createScope(): Promise<CreateScope> {
    const clubId = this.club.clubId();
    const admin = this.club.isAdmin();
    if (!clubId || this.club.membership()?.status !== 'active')
      return { admin, organizerFrom: null, organizerTo: null };
    const turn = await this.rotation.currentTurn(clubId);
    const mine = !!turn && turn.user_id === this.auth.user()?.id;
    return {
      admin,
      organizerFrom: mine ? turn.starts_on : null,
      organizerTo: mine ? turn.ends_on : null,
    };
  }

  canManage(e: Pick<ClubEvent, 'organizer_id'>): boolean {
    const me = this.auth.user()?.id;
    return this.club.isAdmin() || (!!me && e.organizer_id === me);
  }
}
