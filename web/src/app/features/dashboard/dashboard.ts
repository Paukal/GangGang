import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { MatBottomSheet } from '@angular/material/bottom-sheet';
import { MatDialog } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { AuthService } from '../../core/auth.service';
import { ClubService, displayName, shortName } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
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
import { OUT_ICON, OutService, type OutStatus } from '../out/out.service';
import { OutStartSheet } from '../out/out-start.sheet';
import { openOutViewer } from '../out/out-viewer.dialog';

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

  // ------------------------------------------------------------- I'm out / I'm free
  protected readonly outs = inject(OutService);
  private readonly sheet = inject(MatBottomSheet);
  private readonly dialog = inject(MatDialog);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly notify = inject(NotifyService);
  protected readonly shortName = shortName;
  /** Mine first, then everyone else's, newest first. */
  protected readonly outList = computed(() => {
    const me = this.myId();
    const list = this.outs.active();
    return [...list.filter((s) => s.user_id === me), ...list.filter((s) => s.user_id !== me)];
  });
  protected readonly myOut = computed(() => this.outs.byUser().get(this.myId() ?? '') ?? null);
  private readonly memberMap = computed(() => new Map(this.members().map((m) => [m.user_id, m])));

  protected member(id: string): MemberRow | undefined {
    return this.memberMap().get(id);
  }
  protected outIcon(s: OutStatus): string {
    return OUT_ICON[s.mode as 'out' | 'free'] ?? '🍻';
  }

  protected startOut(): void {
    this.sheet.open(OutStartSheet, { ariaLabel: "I'm out or I'm free" });
  }

  protected openOut(i: number): void {
    openOutViewer(this.dialog, { statuses: this.outList(), index: i, members: this.memberMap() });
  }

  /** From a notification: /?out=<id> opens that status. */
  private async openOutFromLink(id: string): Promise<void> {
    void this.router.navigate([], { queryParams: { out: null }, replaceUrl: true });
    const s = await this.outs.find(id);
    if (!s) return;
    if (s.ended_at || Date.parse(s.until) <= Date.now()) {
      this.notify.success('That has ended.');
      return;
    }
    const list = this.outList();
    const i = list.findIndex((x) => x.id === id);
    openOutViewer(this.dialog, {
      statuses: i >= 0 ? list : [s],
      index: Math.max(i, 0),
      members: this.memberMap(),
    });
  }

  constructor() {
    void this.load();
    // Wait for the member list so names and pictures show.
    effect(() => {
      const id = this.route.snapshot.queryParamMap.get('out');
      if (id && this.members().length) void this.openOutFromLink(id);
    });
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
