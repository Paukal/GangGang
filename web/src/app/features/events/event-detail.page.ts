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
import { EventAccess } from './event-access';
import { EventsData } from './events.data';
import {
  CATEGORY_META,
  RSVPS,
  RSVP_META,
  formatEventWhen,
  googleCalendarUrl,
  isOver,
  mapsUrl,
  type EventView,
  type RsvpState,
  type Topic,
} from './events.model';
import { TopicsPanel } from './topics-panel';

interface Group {
  key: RsvpState | 'none';
  label: string;
  members: MemberRow[];
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    MatButtonModule,
    MatButtonToggleModule,
    MatCardModule,
    MatIconModule,
    Avatar,
    PageState,
    TopicsPanel,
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
          @if (e.host; as h) {
            <span class="fact">
              <app-avatar
                [path]="h.avatar_path"
                [url]="h.avatar_url"
                [name]="name(h)"
                [size]="24"
              />
              <span>Hosted by {{ name(h) }}</span>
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
            class="rsvp"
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
                  <span class="person">
                    <app-avatar
                      [path]="m.profile.avatar_path"
                      [url]="m.profile.avatar_url"
                      [name]="name(m.profile)"
                      [size]="28"
                    />
                    {{ m.user_id === myId() ? 'You' : name(m.profile) }}
                  </span>
                }
              </div>
            }
          }
        </mat-card-content>
      </mat-card>

      @if (e.category === 'monthly_table') {
        <app-topics-panel
          [eventId]="e.id"
          [topics]="topics()"
          [open]="topicsOpen()"
          [canManage]="canManage()"
          [myId]="myId()"
          (changed)="load()"
        />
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
    .rsvp {
      inline-size: 100%;
    }
    .rsvp mat-button-toggle {
      flex: 1;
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

  readonly id = input.required<string>();

  protected readonly rsvps = RSVPS;
  protected readonly rsvpMeta = RSVP_META;
  protected readonly name = displayName;
  protected readonly maps = mapsUrl;

  protected readonly event = signal<EventView | null>(null);
  protected readonly topics = signal<Topic[]>([]);
  protected readonly members = signal<MemberRow[]>([]);
  protected readonly error = signal(false);
  protected readonly notFound = signal(false);
  protected readonly busy = signal(false);
  private readonly now = signal(Date.now());

  protected readonly myId = computed(() => this.auth.user()?.id ?? null);
  protected readonly meta = computed(() => CATEGORY_META[this.event()!.category]);
  protected readonly when = computed(() => formatEventWhen(this.event()!));
  protected readonly cancelled = computed(() => this.event()?.status === 'cancelled');
  protected readonly canManage = computed(() => {
    const e = this.event();
    return !!e && this.access.canManage(e);
  });
  protected readonly rsvpOpen = computed(() => {
    const e = this.event();
    return !!e && !this.cancelled() && !isOver(e, this.now());
  });
  protected readonly topicsOpen = computed(() => {
    const e = this.event();
    return !!e && !this.cancelled() && Date.parse(e.starts_at) > this.now();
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
        this.topics.set([]);
        this.notFound.set(false);
        void this.load();
      });
      const sub = this.data
        .changes(id)
        .pipe(debounceTime(400))
        .subscribe(() => void this.load());
      onCleanup(() => sub.unsubscribe());
    });
    const tick = setInterval(() => this.now.set(Date.now()), 60_000);
    this.destroyRef.onDestroy(() => clearInterval(tick));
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
      if (event.category === 'monthly_table') this.topics.set(await this.data.topics(event.id));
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
