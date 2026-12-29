import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { debounceTime } from 'rxjs';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatCardModule } from '@angular/material/card';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { AuthService } from '../../core/auth.service';
import { ClubService, displayName } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { Avatar } from '../../shared/ui/avatar';
import { confirmAction } from '../../shared/ui/confirm-dialog';
import { PageState } from '../../shared/ui/page-state';
import { MembersData, type MemberRow } from '../members/members.data';
import { PollCard } from '../polls/poll-card';
import { openPollCreate } from '../polls/poll-create.dialog';
import { PollsData, isPollOpen, type Poll } from '../polls/polls.data';
import { EventAccess } from './event-access';
import { EventsData } from './events.data';
import { openConfirmAttendance } from './confirm-attendance.dialog';
import {
  CATEGORY_META,
  RSVPS,
  RSVP_META,
  attendanceFinal,
  canConfirmAttendance,
  checkInOpen,
  formatEventWhen,
  googleCalendarUrl,
  isOver,
  mapsUrl,
  type EventView,
  type RsvpState,
} from './events.model';

interface Group {
  key: RsvpState | 'none';
  label: string;
  members: MemberRow[];
}

import { EventExpenses } from './event-expenses';
import { LocationCard } from '../chat/location-card';
import { EventPhotos } from './event-photos';
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    EventPhotos,
    EventExpenses,
    LocationCard,
    RouterLink,
    MatButtonModule,
    MatButtonToggleModule,
    MatCardModule,
    MatIconModule,
    Avatar,
    PageState,
    PollCard,
  ],
  template: `
    @if (error()) {
      <app-page-state kind="error" title="Couldn't load the event" (retry)="load()" />
    } @else if (notFound()) {
      <app-page-state kind="empty" icon="event_busy" title="Event not found">
        <a mat-button routerLink="/events">All events</a>
      </app-page-state>
    } @else if (event(); as e) {
      <a mat-button routerLink="/events" class="back">
        <mat-icon>arrow_back</mat-icon>
        Events
      </a>

      <header class="page-header">
        <p class="cat">
          <mat-icon inline aria-hidden="true">{{ meta().icon }}</mat-icon>
          {{ meta().label }}
        </p>
        <h1 [class.struck]="cancelled()">{{ e.title }}</h1>
        <p class="when">{{ when() }}</p>
      </header>

      @if (cancelled()) {
        <div class="banner warn" role="status">
          <mat-icon>event_busy</mat-icon>
          <span>
            This event was cancelled.
            @if (e.cancel_reason) {
              {{ e.cancel_reason }}
            }
          </span>
        </div>
      }

      <mat-card appearance="outlined">
        <mat-card-content class="facts">
          @if (e.location) {
            <a class="fact" [href]="maps(e.location)" target="_blank" rel="noopener">
              <mat-icon>place</mat-icon>
              <span>{{ e.location }}</span>
            </a>
          }
          @if (e.lat != null && e.lng != null) {
            <app-location-card label="Check-in spot" class="spot-map" [lat]="e.lat" [lng]="e.lng" />
          }
          @if (e.organizer; as o) {
            <span class="fact">
              <app-avatar
                [path]="o.avatar_path"
                [url]="o.avatar_url"
                [name]="name(o)"
                [size]="24"
              />
              <span>Organized by {{ name(o) }}</span>
            </span>
          }
          @if (e.external_url) {
            <a class="fact" [href]="e.external_url" target="_blank" rel="noopener noreferrer">
              <mat-icon>link</mat-icon>
              <span class="ellipsis">{{ e.external_url }}</span>
            </a>
          }
          @if (e.description) {
            <p class="description">{{ e.description }}</p>
          }
        </mat-card-content>
        <mat-card-actions class="wrap">
          @if (!cancelled()) {
            <a mat-button [href]="calendarUrl()" target="_blank" rel="noopener">
              <mat-icon>calendar_add_on</mat-icon>
              Add to Google Calendar
            </a>
          }
          @if (canManage() && !cancelled()) {
            <a mat-button [routerLink]="['/events', e.id, 'edit']">
              <mat-icon>edit</mat-icon>
              Edit
            </a>
            <button mat-button type="button" (click)="cancel()" [disabled]="busy()">
              <mat-icon>event_busy</mat-icon>
              Cancel event
            </button>
          }
        </mat-card-actions>
      </mat-card>

      <mat-card appearance="outlined">
        <mat-card-header>
          <mat-card-title>Are you coming?</mat-card-title>
          <mat-card-subtitle>
            {{ counts().attending }} going · {{ counts().maybe }} maybe ·
            {{ counts().not_attending }} can't
          </mat-card-subtitle>
        </mat-card-header>
        <mat-card-content>
          <mat-button-toggle-group
            class="rsvp toggle-fill"
            hideSingleSelectionIndicator
            [value]="myRsvp()"
            (change)="rsvp($event.value)"
            [disabled]="!rsvpOpen() || busy()"
            aria-label="Your RSVP"
          >
            @for (r of rsvps; track r) {
              <mat-button-toggle [value]="r">
                <mat-icon>{{ rsvpMeta[r].icon }}</mat-icon>
                {{ rsvpMeta[r].label }}
              </mat-button-toggle>
            }
          </mat-button-toggle-group>
          @if (!rsvpOpen() && !cancelled()) {
            <p class="muted">This event is over.</p>
          }

          @for (g of groups(); track g.key) {
            @if (g.members.length) {
              <h3 class="sub">{{ g.label }} ({{ g.members.length }})</h3>
              <div class="people">
                @for (m of g.members; track m.user_id) {
                  <a class="person" [routerLink]="['/members', m.user_id]">
                    <app-avatar
                      [path]="m.profile.avatar_path"
                      [url]="m.profile.avatar_url"
                      [name]="name(m.profile)"
                      [size]="28"
                    />
                    {{ m.user_id === myId() ? 'You' : name(m.profile) }}
                  </a>
                }
              </div>
            }
          }
        </mat-card-content>
      </mat-card>

      @if (showCheckins()) {
        <mat-card appearance="outlined">
          <mat-card-header>
            <mat-card-title>Who was there</mat-card-title>
            <mat-card-subtitle>
              @if (final()) {
                Final{{ event()!.attendance_confirmed_at ? ': confirmed by the organizer' : '' }}
              } @else {
                @if (event()!.lat != null) {
                  Open GangGang when you get there and you're checked in automatically, or tap "I'm
                  here". Each event is worth 10 points.
                } @else {
                  Tap "I'm here" when you arrive: each event is worth 10 points.
                }
              }
            </mat-card-subtitle>
          </mat-card-header>
          <mat-card-content>
            @if (checkinOpen()) {
              <div class="checkin-row">
                @if (checkedIn()) {
                  <span class="here">
                    <mat-icon aria-hidden="true">where_to_vote</mat-icon>
                    You're checked in
                  </span>
                  <button mat-button type="button" (click)="checkIn(false)" [disabled]="busy()">
                    Undo
                  </button>
                } @else {
                  <button mat-flat-button type="button" (click)="checkIn(true)" [disabled]="busy()">
                    <mat-icon>where_to_vote</mat-icon>
                    I'm here
                  </button>
                }
              </div>
            }
            @if (checkinPeople().length) {
              <div class="people">
                @for (m of checkinPeople(); track m.user_id) {
                  <a class="person" [routerLink]="['/members', m.user_id]">
                    <app-avatar
                      [path]="m.profile.avatar_path"
                      [url]="m.profile.avatar_url"
                      [name]="name(m.profile)"
                      [size]="28"
                    />
                    {{ m.user_id === myId() ? 'You' : name(m.profile) }}
                  </a>
                }
              </div>
            } @else {
              <p class="muted">Nobody has checked in yet.</p>
            }
            @if (canManage() && canConfirm()) {
              <button mat-stroked-button type="button" class="confirm" (click)="confirmWhoCame()">
                <mat-icon>fact_check</mat-icon>
                Confirm who came
              </button>
            }
          </mat-card-content>
        </mat-card>
      }

      @if (showCheckins()) {
        <app-event-photos [eventId]="e.id" [pointsUntil]="photoPointsUntil()" />
      }

      @if (!cancelled() && members().length) {
        <app-event-expenses
          [eventId]="e.id"
          [members]="members()"
          [defaultIds]="expenseDefaults()"
        />
      }

      @if (polls().length || (canManage() && !cancelled())) {
        <mat-card appearance="outlined">
          <mat-card-header class="polls-header">
            <mat-card-title>Polls</mat-card-title>
            @if (canManage() && !cancelled()) {
              <button mat-button type="button" (click)="newPoll()">
                <mat-icon>add</mat-icon>
                New poll
              </button>
            }
          </mat-card-header>
          <mat-card-content class="polls">
            @for (p of polls(); track p.id) {
              <app-poll-card
                [poll]="p"
                [members]="memberMap()"
                [myId]="myId()"
                [now]="now()"
                (changed)="loadPolls()"
              />
            } @empty {
              <p class="muted">Ask the group to pick a date, a place or what to bring.</p>
            }
          </mat-card-content>
        </mat-card>
      }
    } @else {
      <app-page-state kind="loading" />
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .polls-header {
      align-items: center;
      justify-content: space-between;
    }
    .polls {
      display: grid;
      gap: 16px;
    }
    .polls app-poll-card + app-poll-card {
      padding-block-start: 16px;
      border-block-start: 1px solid var(--mat-sys-outline-variant);
    }
    .back {
      align-self: flex-start;
      margin-inline-start: -12px;
    }
    .page-header {
      margin: 0;
    }
    .cat {
      display: flex;
      align-items: center;
      gap: 4px;
      margin: 0;
      color: var(--mat-sys-primary);
      font: var(--mat-sys-label-large);
    }
    .when {
      margin: 0;
      font: var(--mat-sys-title-medium);
    }
    .struck {
      text-decoration: line-through;
    }
    .banner {
      display: flex;
      gap: 8px;
      align-items: center;
      padding: 12px 16px;
      border-radius: 16px;
      background: var(--mat-sys-error-container);
      color: var(--mat-sys-on-error-container);
    }
    .facts {
      display: grid;
      gap: 12px;
      padding-block-start: 16px;
    }
    .fact {
      display: flex;
      align-items: center;
      gap: 10px;
      color: inherit;
      text-decoration: none;
      min-inline-size: 0;
    }
    a.fact:hover span {
      text-decoration: underline;
    }
    .fact mat-icon {
      color: var(--mat-sys-on-surface-variant);
    }
    .ellipsis {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .description {
      margin: 0;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .wrap {
      flex-wrap: wrap;
    }
    .sub {
      font: var(--mat-sys-title-small);
      margin: 16px 0 8px;
    }
    .people {
      display: flex;
      flex-wrap: wrap;
      gap: 8px 16px;
    }
    .person {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      color: inherit;
      text-decoration: none;
      border-radius: 16px;
      padding-inline-end: 6px;
    }
    .person:hover {
      background: var(--mat-sys-surface-container-high);
    }
    .checkin-row {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-block: 8px 12px;
    }
    .here {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      color: var(--mat-sys-primary);
      font: var(--mat-sys-label-large);
    }
    .confirm {
      margin-block-start: 16px;
    }
  `,
})
export class EventDetailPage {
  private readonly data = inject(EventsData);
  private readonly access = inject(EventAccess);
  private readonly club = inject(ClubService);
  private readonly auth = inject(AuthService);
  private readonly membersData = inject(MembersData);
  private readonly notify = inject(NotifyService);
  private readonly dialog = inject(MatDialog);
  private readonly destroyRef = inject(DestroyRef);
  private readonly pollsData = inject(PollsData);

  readonly id = input.required<string>();

  protected readonly rsvps = RSVPS;
  protected readonly rsvpMeta = RSVP_META;
  protected readonly name = displayName;
  protected readonly maps = mapsUrl;

  protected readonly event = signal<EventView | null>(null);
  protected readonly members = signal<MemberRow[]>([]);
  protected readonly error = signal(false);
  protected readonly notFound = signal(false);
  protected readonly busy = signal(false);
  protected readonly now = signal(Date.now());

  protected readonly myId = computed(() => this.auth.user()?.id ?? null);
  protected readonly meta = computed(() => CATEGORY_META[this.event()!.category]);
  protected readonly when = computed(() => formatEventWhen(this.event()!));
  protected readonly cancelled = computed(() => this.event()?.status === 'cancelled');
  /** Open polls first, then resolved ones (each newest first). */
  protected readonly polls = computed(() => {
    const now = this.now();
    const all = this.allPolls();
    return [...all.filter((p) => isPollOpen(p, now)), ...all.filter((p) => !isPollOpen(p, now))];
  });
  private readonly allPolls = signal<Poll[]>([]);
  protected readonly memberMap = computed(
    () => new Map(this.members().map((m) => [m.user_id, m] as const)),
  );
  protected readonly canManage = computed(() => {
    const e = this.event();
    return !!e && this.access.canManage(e);
  });
  protected readonly rsvpOpen = computed(() => {
    const e = this.event();
    return !!e && !this.cancelled() && !isOver(e, this.now());
  });
  protected readonly myRsvp = computed(
    () => this.event()?.attendance.find((a) => a.user_id === this.myId())?.rsvp ?? null,
  );
  protected readonly counts = computed(() => {
    const counts = { attending: 0, maybe: 0, not_attending: 0 };
    for (const a of this.event()?.attendance ?? []) counts[a.rsvp]++;
    return counts;
  });
  protected readonly calendarUrl = computed(() => {
    const e = this.event()!;
    return googleCalendarUrl(e, `${location.origin}/events/${e.id}`);
  });
  // -- Who was there (check-ins) -------------------------------------------------------------
  protected readonly final = computed(() => {
    const e = this.event();
    return !!e && attendanceFinal(e);
  });
  protected readonly checkinOpen = computed(() => {
    const e = this.event();
    return !!e && checkInOpen(e, this.now());
  });
  protected readonly canConfirm = computed(() => {
    const e = this.event();
    return !!e && canConfirmAttendance(e, this.now());
  });
  /** From 1 h before the start (scheduled events only). */
  protected readonly showCheckins = computed(() => {
    const e = this.event();
    return !!e && !this.cancelled() && this.now() >= Date.parse(e.starts_at) - 3_600_000;
  });
  /** +5 for a photo within 48 h of the end, if I was there (organizer, checked in or going). */
  protected readonly photoPointsUntil = computed(() => {
    const e = this.event();
    const me = this.myId();
    if (!e || !me || this.cancelled()) return null;
    const there = e.organizer_id === me || this.checkedIn() || this.myRsvp() === 'attending';
    if (!there) return null;
    const end = e.ends_at ? Date.parse(e.ends_at) : Date.parse(e.starts_at) + 4 * 3_600_000;
    const until = end + 48 * 3_600_000;
    return this.now() < until ? new Date(until).toISOString() : null;
  });
  protected readonly checkedIn = computed(
    () => !!this.event()?.checkins.some((c) => c.user_id === this.myId()),
  );
  /** Ticked when adding an expense: the organizer, who's going and who checked in. */
  protected readonly expenseDefaults = computed(() => {
    const e = this.event();
    if (!e) return [];
    const ids = new Set<string>();
    if (e.organizer_id) ids.add(e.organizer_id);
    for (const a of e.attendance) if (a.rsvp === 'attending') ids.add(a.user_id);
    for (const c of e.checkins) ids.add(c.user_id);
    return [...ids];
  });
  protected readonly checkinPeople = computed(() => {
    const ids = new Set((this.event()?.checkins ?? []).map((c) => c.user_id));
    return this.members().filter((m) => ids.has(m.user_id));
  });

  async checkIn(here: boolean): Promise<void> {
    const e = this.event();
    const me = this.myId();
    if (!e || !me) return;
    this.busy.set(true);
    const previous = e.checkins;
    this.event.set({
      ...e,
      checkins: here
        ? [...previous.filter((c) => c.user_id !== me), { user_id: me, source: 'self' }]
        : previous.filter((c) => c.user_id !== me),
    });
    try {
      await this.data.checkIn(e.id, here);
    } catch (err) {
      this.event.set({ ...e, checkins: previous });
      this.notify.error(err, 'Could not check you in.');
    } finally {
      this.busy.set(false);
    }
  }

  async confirmWhoCame(): Promise<void> {
    const e = this.event();
    if (!e) return;
    const preselected = new Set([
      ...e.checkins.map((c) => c.user_id),
      ...e.attendance.filter((a) => a.rsvp === 'attending').map((a) => a.user_id),
    ]);
    const ids = await openConfirmAttendance(this.dialog, {
      title: e.title,
      members: this.members(),
      preselected: [...preselected],
    });
    if (!ids) return;
    this.busy.set(true);
    try {
      await this.data.confirmAttendance(e.id, ids);
      this.notify.success('Thanks! Points are given.');
      await this.load();
    } catch (err) {
      this.notify.error(err, 'Could not save who came.');
    } finally {
      this.busy.set(false);
    }
  }

  /** Active members grouped by RSVP, plus who hasn't answered. */
  protected readonly groups = computed<Group[]>(() => {
    const byUser = new Map((this.event()?.attendance ?? []).map((a) => [a.user_id, a.rsvp]));
    const groups: Group[] = [
      { key: 'attending', label: 'Going', members: [] },
      { key: 'maybe', label: 'Maybe', members: [] },
      { key: 'not_attending', label: "Can't go", members: [] },
      { key: 'none', label: 'No answer yet', members: [] },
    ];
    for (const m of this.members()) {
      const r = byUser.get(m.user_id);
      if (!r && (m.status !== 'active' || !this.rsvpOpen())) continue;
      groups.find((g) => g.key === (r ?? 'none'))!.members.push(m);
    }
    return groups;
  });

  constructor() {
    // (Re)load and follow live changes for the current event; the component is reused
    // when navigating from one event to another.
    effect((onCleanup) => {
      const id = this.id();
      untracked(() => {
        this.event.set(null);
        this.allPolls.set([]);
        this.notFound.set(false);
        void this.load();
      });
      const sub = this.data
        .changes(id)
        .pipe(debounceTime(400))
        .subscribe(() => void this.load());
      const clubId = untracked(() => this.club.clubId());
      const pollSub = clubId
        ? this.pollsData
            .changes(clubId, `event:${id}`)
            .pipe(debounceTime(250))
            .subscribe(() => void this.loadPolls())
        : null;
      onCleanup(() => {
        sub.unsubscribe();
        pollSub?.unsubscribe();
      });
    });
    const tick = setInterval(() => this.now.set(Date.now()), 60_000);
    this.destroyRef.onDestroy(() => clearInterval(tick));
  }

  async loadPolls(): Promise<void> {
    const id = this.id();
    try {
      const polls = await this.pollsData.forEvent(id);
      if (id === this.id()) this.allPolls.set(polls);
    } catch (e) {
      console.error(e);
    }
  }

  protected async newPoll(): Promise<void> {
    const e = this.event();
    const clubId = this.club.clubId();
    if (!e || !clubId) return;
    const id = await openPollCreate(this.dialog, {
      clubId,
      eventId: e.id,
      where: `For ${e.title}`,
    });
    if (id) await this.loadPolls();
  }

  async load(): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId) return;
    this.error.set(false);
    try {
      const id = this.id();
      const [event, members] = await Promise.all([
        this.data.get(id),
        this.members().length
          ? Promise.resolve(this.members())
          : this.membersData.list(clubId, ['active', 'paused']),
      ]);
      this.members.set(members);
      if (id !== this.id()) return; // navigated to another event meanwhile
      if (!event) {
        this.notFound.set(true);
        return;
      }
      this.event.set(event);
    } catch (e) {
      console.error(e);
      if (!this.event()) this.error.set(true);
    }
  }

  async rsvp(value: RsvpState): Promise<void> {
    const e = this.event();
    if (!e) return;
    this.busy.set(true);
    // Optimistic: show the choice immediately.
    const previous = e.attendance;
    this.event.set({
      ...e,
      attendance: [
        ...previous.filter((a) => a.user_id !== this.myId()),
        { user_id: this.myId()!, rsvp: value },
      ],
    });
    try {
      await this.data.setRsvp(e.id, value);
    } catch (err) {
      this.event.set({ ...e, attendance: previous });
      this.notify.error(err, 'Could not save your answer.');
    } finally {
      this.busy.set(false);
    }
  }

  async cancel(): Promise<void> {
    const e = this.event();
    if (!e) return;
    const ok = await confirmAction(this.dialog, {
      title: 'Cancel this event?',
      message: `Everyone who hasn't declined will be notified that "${e.title}" is cancelled.`,
      confirmLabel: 'Cancel event',
      destructive: true,
    });
    if (!ok) return;
    this.busy.set(true);
    try {
      await this.data.cancel(e.id, null);
      this.notify.success('Event cancelled');
      await this.load();
    } catch (err) {
      this.notify.error(err);
    } finally {
      this.busy.set(false);
    }
  }
}
