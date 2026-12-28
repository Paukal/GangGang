import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { MatDialog } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { AuthService } from '../../core/auth.service';
import { ClubService, displayName, shortName } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { InstallService } from '../../core/install.service';
import { PresenceService } from '../../core/presence.service';
import {
  addDays,
  clubInstant,
  clubLocalParts,
  formatClubInstant,
  formatWeekRange,
  isoWeekNumber,
  localDate,
  weekStart,
  formatUntil,
} from '../../shared/time/club-time';
import { Avatar } from '../../shared/ui/avatar';
import { Logo } from '../../shared/ui/logo';
import { NotificationService } from '../notifications/notification.service';
import { PageState } from '../../shared/ui/page-state';
import { AvailabilityData, type HomeWeek } from '../availability/availability.data';
import {
  DAY_LONG,
  moodEmoji,
  weekPhase,
  type Week,
  type WeekSummary,
} from '../availability/availability.model';
import {
  RotationData,
  isWeekTurn,
  organizerTitle,
  turnText,
  type Assignment,
  type OrganizerOffer,
  type VolunteerState,
} from '../rotation/rotation.data';
import { confirmAction } from '../../shared/ui/confirm-dialog';
import { EventCard } from '../events/event-card';
import { TopComments } from '../availability/top-comments';
import { ActivityFeed } from './activity-feed';
import { TopMonth } from '../scores/top-month';
import { MembersData, type MemberRow } from '../members/members.data';
import { EventsData } from '../events/events.data';
import { checkInOpen, type EventView, type RsvpState } from '../events/events.model';
import { OutService } from '../out/out.service';
import { SealedChatService } from '../chat/sealed-chat.service';
import { OnlineNow } from '../chat/online-now';
import { StoryTap } from '../out/story-tap';
import { openOutViewer } from '../out/out-viewer.dialog';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    Logo,
    RouterLink,
    MatButtonModule,
    MatCardModule,
    MatIconModule,
    Avatar,
    PageState,
    EventCard,
    TopComments,
    ActivityFeed,
    TopMonth,
    OnlineNow,
    StoryTap,
  ],
  templateUrl: './dashboard.html',
  styleUrl: './dashboard.scss',
})
export class Dashboard {
  /** ?mood=<user id> from a "commented on your mood" notification. */
  readonly mood = input<string>();
  private readonly topComments = viewChild(TopComments);
  /** Latest activity → someone's mood: open its comments (scrolls the mood card into view). */
  protected async openMood(userId: string): Promise<void> {
    const opened = await this.topComments()?.openThread(userId);
    // An older week's mood: their profile instead.
    if (!opened) void this.router.navigate(['/members', userId]);
  }
  protected openAllMoods(): void {
    void this.topComments()?.openAll();
  }
  private readonly availability = inject(AvailabilityData);
  private readonly events = inject(EventsData);
  private readonly membersData = inject(MembersData);
  private readonly rotation = inject(RotationData);
  private readonly auth = inject(AuthService);
  protected readonly club = inject(ClubService);

  protected readonly notifications = inject(NotificationService);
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
  /** This week's events (the meet), shown above the pinned ones. */
  protected readonly weekEvents = signal<EventView[]>([]);
  /** Events today and tomorrow (club time): the reminder at the top of Home. */
  private readonly nearEvents = signal<EventView[]>([]);
  protected readonly soon = computed(() => {
    const today = localDate();
    const now = Date.now();
    const e = this.nearEvents().find(
      (x) =>
        x.status === 'scheduled' &&
        Date.parse(x.ends_at ?? x.starts_at) + (x.ends_at ? 0 : 2 * 3_600_000) > now,
    );
    if (!e) return null;
    const { date, time } = clubLocalParts(e.starts_at);
    return {
      event: e,
      label: `${date === today ? 'Today' : 'Tomorrow'} · ${time}`,
      mine: e.attendance.find((a) => a.user_id === this.myId())?.rsvp ?? null,
      checkin: checkInOpen(e, now),
      here: e.checkins.some((c) => c.user_id === this.myId()),
    };
  });
  /** Pinned events that aren't already shown as this week's. */
  protected readonly pinnedOnly = computed(() => {
    const shown = new Set(this.weekEvents().map((e) => e.id));
    return this.pinned().filter((e) => !shown.has(e.id));
  });
  private readonly hasWeekEvent = signal(false);
  protected readonly moodRows = signal<
    { user_id: string; score: number; comment: string | null; is_visible?: boolean }[]
  >([]);
  protected readonly members = signal<MemberRow[]>([]);
  protected readonly canRepeat = signal(false);
  protected readonly rsvpPending = signal<HomeWeek['rsvp_pending']>([]);
  protected readonly pollsPending = signal<HomeWeek['polls_pending']>([]);
  private readonly birthdayRows = signal<HomeWeek['birthdays']>([]);
  protected readonly busy = signal(false);
  /** "Can you organize this week?" questions for me. */
  protected readonly offers = signal<OrganizerOffer[]>([]);
  protected readonly volunteerState = signal<VolunteerState | null>(null);
  /** Anyone but the organizer, while this week has no meet yet. */
  protected readonly mayVolunteer = computed(() => !!this.volunteerState()?.can_volunteer);
  /** Falling behind on points: also a highlighted "Your turn" card (and a Monday nudge). */
  protected readonly canVolunteer = computed(
    () => this.mayVolunteer() && !!this.volunteerState()?.behind,
  );
  /** Counts loads, so child cards refresh with Home. */
  protected readonly loadCount = signal(0);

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
    () =>
      this.organizer()?.status === 'replacement_requested' &&
      !this.iAmOrganizer() &&
      !this.offers().some((o) => o.assignment_id === this.organizer()?.id),
  );
  /** The organizer can still pass the week on (no meet yet). */
  protected readonly canSkip = computed(
    () => this.iAmOrganizer() && this.organizer()?.status === 'assigned' && !this.hasWeekEvent(),
  );
  protected readonly bestDays = computed(() =>
    (this.summary()?.top_days ?? []).map((d) => ({
      name: DAY_LONG[d - 1],
      count: this.summary()!.days[d - 1].available,
    })),
  );
  protected readonly needsAvailability = computed(() => this.weekOpen() && !this.submitted());
  /** Everything waiting on me, for the "Your turn" card. */
  /** Events to answer, minus the one in the Today/Tomorrow card (shown there). */
  protected readonly rsvpList = computed(() => {
    const id = this.soon()?.event.id;
    return this.rsvpPending().filter((e) => e.id !== id);
  });
  protected readonly todoCount = computed(
    () =>
      (this.needsAvailability() ? 1 : 0) +
      (this.needsReplacement() ? 1 : 0) +
      (this.canVolunteer() ? 1 : 0) +
      this.offers().length +
      (this.needsEvent() ? 1 : 0) +
      this.rsvpList().length +
      this.pollsPending().length,
  );
  /** "Tomas · today", "Aistė · in 3 days". */
  protected readonly birthdays = computed(() => {
    const byId = new Map(this.members().map((m) => [m.user_id, m]));
    const me = this.myId();
    return this.birthdayRows()
      .filter((b) => byId.has(b.user_id))
      .map((b) => ({
        user_id: b.user_id,
        name: b.user_id === me ? 'Your' : displayName(byId.get(b.user_id)!.profile) + "'s",
        when:
          b.days === 0
            ? 'birthday is today!'
            : b.days === 1
              ? 'birthday is tomorrow'
              : `birthday is in ${b.days} days`,
      }));
  });
  /** Organizer of a week turn without a meet planned yet (day turns: a meet is optional). */
  protected readonly needsEvent = computed(
    () =>
      this.iAmOrganizer() &&
      this.organizer()?.status === 'assigned' &&
      this.organizer()?.unit === 'week' &&
      !this.hasWeekEvent(),
  );
  /** "Organizer this week" or "Organizer until Thu". */
  protected readonly orgTitle = computed(() => organizerTitle(this.organizer()));
  /** "this week" / "this turn", for the organizer's texts. */
  protected readonly turnWord = computed(() => {
    const o = this.organizer();
    return o && !isWeekTurn(o) ? 'this turn' : 'this week';
  });
  protected readonly nextOrganizer = signal<HomeWeek['next_organizer']>(null);
  /** "Next: Aistė from Fri", shown for turns that aren't a plain week. */
  protected readonly nextLine = computed(() => {
    const o = this.organizer();
    const n = this.nextOrganizer();
    if (!o || !n || isWeekTurn(o)) return null;
    const m = this.members().find((x) => x.user_id === n.user_id);
    const who = n.user_id === this.myId() ? 'You' : m ? shortName(m.profile) : 'Someone';
    return `Next: ${who} from ${formatUntil(n.week_start)}`;
  });
  /** Points for volunteering: +10 in day turns, +20 in week turns. */
  protected readonly volunteerReward = computed(() =>
    this.organizer()?.unit === 'day' ? '+10' : '+20',
  );
  protected readonly moodEmoji = moodEmoji;
  protected readonly name = displayName;
  protected readonly presence = inject(PresenceService);
  protected readonly install = inject(InstallService);

  protected async installApp(): Promise<void> {
    if (await this.install.install())
      this.notify.success('Installed: open GangGang from your home screen.');
  }

  // ------------------------------------------------------------- I'm out / I'm free
  protected readonly outs = inject(OutService);
  private readonly dialog = inject(MatDialog);
  private readonly sealed = inject(SealedChatService);
  protected readonly restoreChats = signal(false);
  protected async chatBackup() {
    const user = this.auth.user()?.id;
    const generation = this.auth.generation();
    const active = () => this.auth.generation() === generation && this.auth.user()?.id === user;
    if (!user) return;
    const { ChatKeysDialog } = await import('../chat/chat-keys.dialog');
    if (active())
      this.dialog.open(ChatKeysDialog, {
        data: { user, active, channel: null },
        autoFocus: 'dialog',
        width: '440px',
        maxWidth: '95vw',
      });
  }
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly notify = inject(NotifyService);
  /** Mine first, then everyone else's, newest first. */
  protected readonly outList = computed(() => {
    const me = this.myId();
    const list = this.outs.active();
    return [...list.filter((s) => s.user_id === me), ...list.filter((s) => s.user_id !== me)];
  });
  private readonly memberMap = computed(() => new Map(this.members().map((m) => [m.user_id, m])));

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
    effect((onCleanup) => {
      const user = this.auth.user()?.id;
      this.sealed.revision();
      this.restoreChats.set(false);
      if (!user) return;
      let active = true;
      onCleanup(() => {
        active = false;
      });
      void this.sealed
        .inspectRecovery(user)
        .then((status) => {
          if (active)
            this.restoreChats.set(status.registered && !status.unlocked && !status.setupPending);
        })
        .catch(() => {
          /* The backup panel can retry when back online. */
        });
    });
    // Wait for the member list so names and pictures show.
    effect(() => {
      const id = this.route.snapshot.queryParamMap.get('out');
      if (id && this.members().length) void this.openOutFromLink(id);
    });
  }

  protected when(iso: string): string {
    return formatClubInstant(iso);
  }

  protected pollLink(p: HomeWeek['polls_pending'][number]): string[] {
    return p.event_id ? ['/events', p.event_id] : ['/chat', p.slug ?? ''];
  }

  protected offerFrom(o: OrganizerOffer): string {
    const m = this.members().find((x) => x.user_id === o.from_user_id);
    return m ? shortName(m.profile) : 'The organizer';
  }

  protected offerWeek(o: OrganizerOffer): string {
    const text = turnText(o);
    return text === 'this week' ? text : isWeekTurn(o) ? 'the week of ' + text : text;
  }

  protected async answerOffer(o: OrganizerOffer, accept: boolean): Promise<void> {
    this.busy.set(true);
    try {
      await this.rotation.respondOffer(o.assignment_id, accept);
      this.offers.update((list) => list.filter((x) => x.assignment_id !== o.assignment_id));
      this.notify.success(
        accept ? "You're organizing. Thank you!" : 'Thanks. The next person will be asked.',
      );
      if (accept) void this.load(true);
    } catch (e) {
      this.notify.error(e, 'Could not save your answer.');
      void this.load(true);
    } finally {
      this.busy.set(false);
    }
  }

  protected async volunteer(): Promise<void> {
    const org = this.organizer();
    if (!org) return;
    const reward =
      org.unit === 'day'
        ? 'you organize instead: +10 if at least 2 others come to a meet'
        : `you organize ${turnText(org)}'s meet: +20 when at least 2 others come`;
    const ok = await confirmAction(this.dialog, {
      title: 'Volunteer to organize?',
      message: `${this.name(org.profile)} gets your offer in a private chat and can say yes or no. If they say yes, ${reward}.`,
      confirmLabel: 'Send offer',
    });
    if (!ok) return;
    this.busy.set(true);
    try {
      await this.rotation.volunteer(org.id);
      this.volunteerState.update((v) => v && { ...v, can_volunteer: false, request: 'pending' });
      this.notify.success("Offer sent. You'll get a notification with the answer.");
    } catch (e) {
      this.notify.error(e, 'Could not send the offer.');
    } finally {
      this.busy.set(false);
    }
  }

  /** Organizer: "Can't organize this week". */
  protected async cantOrganize(): Promise<void> {
    const org = this.organizer();
    if (!org) return;
    const ok = await confirmAction(this.dialog, {
      title: `Can't organize ${this.turnWord()}?`,
      message:
        org.unit === 'day'
          ? "The next person in the rotation is asked to take over, and you'll take their next turn."
          : "The next person in the rotation is asked to take over, and you'll take their next turn. If nobody can, there's no penalty and you keep your turn.",
      confirmLabel: "Can't organize",
    });
    if (!ok) return;
    this.busy.set(true);
    try {
      await this.rotation.requestReplacement(org.id, '');
      this.notify.success('The next person has been asked');
      void this.load(true);
    } catch (e) {
      this.notify.error(e, 'Could not pass the week on.');
    } finally {
      this.busy.set(false);
    }
  }

  /** "Same as last week" straight from Home. */
  protected async repeatLastWeek(): Promise<void> {
    const week = this.week();
    if (!week) return;
    this.busy.set(true);
    try {
      await this.availability.repeatLastWeek(week.id);
      this.submitted.set(true);
      this.notify.success('Done: same days as last week. Change them in Availability.');
      void this.load(true);
    } catch (e) {
      this.notify.error(e, 'Could not copy last week.');
    } finally {
      this.busy.set(false);
    }
  }

  protected async checkIn(id: string): Promise<void> {
    const me = this.myId();
    if (!me) return;
    this.busy.set(true);
    try {
      await this.events.checkIn(id, true);
      this.nearEvents.update((list) =>
        list.map((e) =>
          e.id === id ? { ...e, checkins: [...e.checkins, { user_id: me, source: 'self' }] } : e,
        ),
      );
      this.notify.success("You're checked in: +10 points once the list is final");
    } catch (e) {
      this.notify.error(e, 'Could not check you in.');
    } finally {
      this.busy.set(false);
    }
  }

  protected async rsvp(id: string, answer: RsvpState): Promise<void> {
    this.busy.set(true);
    try {
      await this.events.setRsvp(id, answer);
      this.rsvpPending.update((list) => list.filter((e) => e.id !== id));
      const me = this.myId();
      if (me)
        this.nearEvents.update((list) =>
          list.map((e) =>
            e.id === id
              ? {
                  ...e,
                  attendance: [
                    ...e.attendance.filter((a) => a.user_id !== me),
                    { user_id: me, rsvp: answer },
                  ],
                }
              : e,
          ),
        );
      this.notify.success(answer === 'attending' ? "You're going" : 'Saved: not going');
    } catch (e) {
      this.notify.error(e, 'Could not save your answer.');
    } finally {
      this.busy.set(false);
    }
  }

  async load(quiet = false): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId) return;
    if (!quiet) this.loading.set(true);
    this.loadError.set(false);
    try {
      // One request for the week's data, alongside pinned events and the (shared) member list.
      const today = localDate();
      const me = this.myId();
      const [home, pinned, weekEvents, near, members, offers] = await Promise.all([
        this.availability.homeWeek(clubId),
        this.events.pinned(clubId),
        this.events.thisWeek(clubId, this.monday),
        this.events.between(
          clubId,
          clubInstant(today, '00:00'),
          clubInstant(addDays(today, 2), '00:00'),
        ),
        this.membersData.list(clubId, ['active', 'paused']),
        me ? this.rotation.myOffers(me) : Promise.resolve([]),
      ]);
      this.offers.set(offers);
      void this.rotation
        .volunteerState(home.organizer?.id ?? home.week.id)
        .then((v) => this.volunteerState.set(v))
        .catch(() => this.volunteerState.set(null));
      this.loadCount.update((n) => n + 1);
      this.weekEvents.set(weekEvents);
      this.nearEvents.set(near);
      this.moodRows.set(home.moods);
      this.members.set(members);
      this.pinned.set(pinned);
      this.hasWeekEvent.set(home.has_week_event);
      this.week.set(home.week);
      this.summary.set(home.summary);
      this.organizer.set(home.organizer);
      this.nextOrganizer.set(home.next_organizer ?? null);
      this.submitted.set(home.submitted);
      this.canRepeat.set(home.can_repeat);
      this.rsvpPending.set(home.rsvp_pending ?? []);
      this.pollsPending.set(home.polls_pending ?? []);
      this.birthdayRows.set(home.birthdays ?? []);
    } catch (e) {
      console.error(e);
      this.loadError.set(true);
    } finally {
      this.loading.set(false);
    }
  }
}
