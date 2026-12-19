import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { AuthService } from '../../core/auth.service';
import { ClubService, displayName, shortName } from '../../core/club.service';
import { PresenceService } from '../../core/presence.service';
import {
  formatClubInstant,
  formatWeekRange,
  isoWeekNumber,
  weekStart,
} from '../../shared/time/club-time';
import { Avatar } from '../../shared/ui/avatar';
import { PageState } from '../../shared/ui/page-state';
import { AvailabilityData } from '../availability/availability.data';
import {
  DAY_LONG,
  moodEmoji,
  weekPhase,
  type Week,
  type WeekSummary,
} from '../availability/availability.model';
import { RotationData, type Assignment } from '../rotation/rotation.data';
import { EventCard } from '../events/event-card';
import { TopComments } from '../availability/top-comments';
import { ActivityFeed } from './activity-feed';
import { MembersData, type MemberRow } from '../members/members.data';
import { EventsData } from '../events/events.data';
import type { EventView } from '../events/events.model';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    MatButtonModule,
    MatCardModule,
    MatIconModule,
    Avatar,
    PageState,
    EventCard,
    TopComments,
    ActivityFeed,
  ],
  templateUrl: './dashboard.html',
  styleUrl: './dashboard.scss',
})
export class Dashboard {
  private readonly availability = inject(AvailabilityData);
  private readonly rotation = inject(RotationData);
  private readonly events = inject(EventsData);
  private readonly membersData = inject(MembersData);
  private readonly auth = inject(AuthService);
  protected readonly club = inject(ClubService);

  protected readonly firstName = computed(() => shortName(this.club.profile()) || 'there');
  private readonly monday = weekStart();
  protected readonly weekLabel = `Week ${isoWeekNumber(this.monday)} · ${formatWeekRange(this.monday)}`;

  protected readonly loading = signal(true);
  protected readonly loadError = signal(false);
  protected readonly week = signal<Week | null>(null);
  protected readonly summary = signal<WeekSummary | null>(null);
  protected readonly organizer = signal<Assignment | null>(null);
  protected readonly submitted = signal(false);
  /** Admin-pinned events that haven't finished (top of Home). */
  protected readonly pinned = signal<EventView[]>([]);
  private readonly hasWeekEvent = signal(false);
  protected readonly moodRows = signal<
    { user_id: string; score: number; comment: string | null }[]
  >([]);
  protected readonly members = signal<MemberRow[]>([]);

  protected readonly myId = computed(() => this.auth.user()?.id ?? null);
  protected readonly iAmOrganizer = computed(() => this.organizer()?.user_id === this.myId());
  protected readonly deadline = computed(() => {
    const w = this.week();
    return w ? formatClubInstant(w.deadline_at) : '';
  });
  protected readonly weekOpen = computed(() => {
    const w = this.week();
    return !!w && weekPhase(w) === 'open';
  });
  protected readonly needsReplacement = computed(
    () => this.organizer()?.status === 'replacement_requested' && !this.iAmOrganizer(),
  );
  protected readonly bestDays = computed(() =>
    (this.summary()?.top_days ?? []).map((d) => ({
      name: DAY_LONG[d - 1],
      count: this.summary()!.days[d - 1].available,
    })),
  );
  /** Organizer without a meet planned for their week yet. */
  protected readonly needsEvent = computed(
    () => this.iAmOrganizer() && this.organizer()?.status === 'assigned' && !this.hasWeekEvent(),
  );
  protected readonly moodEmoji = moodEmoji;
  protected readonly name = displayName;
  protected readonly presence = inject(PresenceService);

  constructor() {
    void this.load();
  }

  async load(): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId) return;
    this.loading.set(true);
    this.loadError.set(false);
    try {
      const week = await this.availability.ensureCurrentWeek(clubId);
      const [summary, organizer, rows, pinned, weekEvents, moods, members] = await Promise.all([
        this.availability.getSummary(week.id),
        this.rotation.assignmentForWeek(week.id),
        this.availability.getAvailability(week.id),
        this.events.pinned(clubId),
        this.events.forWeek(clubId, week.week_start),
        this.availability.getMoods(week.id),
        this.membersData.list(clubId, ['active', 'paused']),
      ]);
      this.moodRows.set(moods);
      this.members.set(members);
      this.pinned.set(pinned);
      this.hasWeekEvent.set(weekEvents.length > 0);
      this.week.set(week);
      this.summary.set(summary);
      this.organizer.set(organizer);
      this.submitted.set(rows.some((r) => r.user_id === this.myId()));
    } catch (e) {
      console.error(e);
      this.loadError.set(true);
    } finally {
      this.loading.set(false);
    }
  }
}
