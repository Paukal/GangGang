import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatIconModule } from '@angular/material/icon';
import { AuthService } from '../../core/auth.service';
import { ClubService, shortName } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { addDays, formatDate, isoWeekday, localDate, weekStart } from '../../shared/time/club-time';
import { Avatar } from '../../shared/ui/avatar';
import { PageState } from '../../shared/ui/page-state';
import { MembersData, type MemberRow } from '../members/members.data';
import { AvailabilityData } from './availability.data';
import { STATES, STATE_META, type AvailabilityState } from './availability.model';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

interface Cell {
  date: string;
  day: number;
  inMonth: boolean;
  today: boolean;
  past: boolean;
  available: number;
  maybe: number;
  mine: AvailabilityState | null;
}

/**
 * Month view of availability (club time). Each day shows how many are free and my own answer;
 * tap a day to see who's free and to set my answer for that day.
 */
@Component({
  selector: 'app-availability-calendar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, MatButtonModule, MatButtonToggleModule, MatIconModule, Avatar, PageState],
  template: `
    <div class="head">
      <button mat-icon-button type="button" (click)="move(-1)" aria-label="Previous month">
        <mat-icon>chevron_left</mat-icon>
      </button>
      <h2 aria-live="polite">{{ title() }}</h2>
      <button mat-icon-button type="button" (click)="move(1)" aria-label="Next month">
        <mat-icon>chevron_right</mat-icon>
      </button>
    </div>
    @if (error()) {
      <app-page-state kind="error" title="Couldn't load this month" (retry)="load()" />
    } @else {
      <div class="grid" role="grid" [attr.aria-label]="title()" [class.loading]="loading()">
        <div class="row" role="row">
          @for (w of weekdays; track w) {
            <span class="wd" role="columnheader">{{ w }}</span>
          }
        </div>
        @for (week of weeks(); track week[0].date) {
          <div class="row" role="row">
            @for (c of week; track c.date) {
              <button
                type="button"
                role="gridcell"
                class="cell"
                [class.out]="!c.inMonth"
                [class.past]="c.past"
                [class.today]="c.today"
                [class.sel]="c.date === selected()"
                [style.--heat]="heat(c)"
                [attr.aria-selected]="c.date === selected()"
                [attr.aria-label]="label(c)"
                (click)="selected.set(c.date)"
              >
                <span class="num">{{ c.day }}</span>
                @if (c.available) {
                  <span class="free" aria-hidden="true">{{ c.available }}</span>
                } @else {
                  <span class="free none" aria-hidden="true"></span>
                }
                @if (c.mine) {
                  <span class="me" [attr.data-state]="c.mine" aria-hidden="true"></span>
                }
              </button>
            }
          </div>
        }
      </div>
      <p class="legend" aria-hidden="true">
        <span class="free-chip">3</span>
        free that day
        <span class="me" data-state="available"></span>
        you're free
        <span class="me" data-state="maybe"></span>
        maybe
        <span class="me" data-state="unavailable"></span>
        busy
      </p>

      @if (day(); as d) {
        <div class="day-head">
          <h3>{{ selectedLabel() }}</h3>
          <a mat-button [routerLink]="[]" [queryParams]="{ view: null, week: d.week }">Open week</a>
        </div>
        @if (d.editable) {
          <mat-button-toggle-group
            class="mine"
            hideSingleSelectionIndicator
            aria-label="Your answer for this day"
            [value]="d.mine"
            [disabled]="saving()"
          >
            @for (s of states; track s) {
              <mat-button-toggle [value]="s" (click)="set(s)">
                <mat-icon aria-hidden="true">{{ stateMeta[s].icon }}</mat-icon>
                {{ stateMeta[s].label }}
              </mat-button-toggle>
            }
          </mat-button-toggle-group>
        }
        @for (g of d.groups; track g.key) {
          @if (g.people.length) {
            <h4 class="group">
              {{ g.label }}
              <span class="n">{{ g.people.length }}</span>
            </h4>
            <ul class="people">
              @for (m of g.people; track m.user_id) {
                <li>
                  <a [routerLink]="['/members', m.user_id]">
                    <app-avatar
                      [path]="m.profile.avatar_path"
                      [url]="m.profile.avatar_url"
                      [name]="short(m.profile)"
                      [size]="28"
                    />
                    {{ m.user_id === myId() ? 'You' : short(m.profile) }}
                  </a>
                </li>
              }
            </ul>
          }
        }
      }
    }
  `,
  styles: `
    .head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding-block: 8px;
    }
    h2 {
      margin: 0;
      font: var(--mat-sys-title-medium);
    }
    .grid {
      display: grid;
      gap: 4px;
      transition: opacity 0.2s;
    }
    .grid.loading {
      opacity: 0.5;
    }
    .row {
      display: grid;
      grid-template-columns: repeat(7, minmax(0, 1fr));
      gap: 4px;
    }
    .wd {
      text-align: center;
      font: var(--mat-sys-label-small);
      color: var(--mat-sys-on-surface-variant);
    }
    .cell {
      position: relative;
      display: grid;
      justify-items: center;
      align-content: start;
      gap: 2px;
      min-block-size: 52px;
      padding: 6px 0;
      border: 0;
      border-radius: 12px;
      /* More people free → stronger colour. */
      background: color-mix(
        in srgb,
        var(--mat-sys-primary) calc(var(--heat, 0) * 45%),
        var(--mat-sys-surface-container-low)
      );
      color: var(--mat-sys-on-surface);
      font: var(--mat-sys-body-medium);
      cursor: pointer;
    }
    .cell.out {
      opacity: 0.45;
    }
    .cell.past .num {
      color: var(--mat-sys-on-surface-variant);
    }
    .cell.today .num {
      display: grid;
      place-items: center;
      inline-size: 24px;
      block-size: 24px;
      margin-block: -2px;
      border-radius: 50%;
      background: var(--mat-sys-primary);
      color: var(--mat-sys-on-primary);
    }
    .cell.sel {
      outline: 2px solid var(--mat-sys-primary);
      outline-offset: -2px;
    }
    .cell:focus-visible {
      outline: 2px solid var(--mat-sys-primary);
    }
    .free {
      min-block-size: 16px;
      font: var(--mat-sys-label-small);
      font-weight: 700;
    }
    .me {
      display: inline-block;
      inline-size: 8px;
      block-size: 8px;
      border-radius: 50%;
    }
    .cell .me {
      position: absolute;
      inset-block-start: 5px;
      inset-inline-end: 5px;
    }
    .me[data-state='available'] {
      background: var(--mat-sys-primary);
      box-shadow: 0 0 0 1.5px var(--mat-sys-surface);
    }
    .me[data-state='maybe'] {
      box-sizing: border-box;
      border: 2px solid var(--mat-sys-primary);
      background: var(--mat-sys-surface);
    }
    .me[data-state='unavailable'] {
      background: var(--mat-sys-outline);
      box-shadow: 0 0 0 1.5px var(--mat-sys-surface);
    }
    .legend {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px 6px;
      margin: 10px 2px 0;
      font: var(--mat-sys-body-small);
      color: var(--mat-sys-on-surface-variant);
    }
    .legend .me {
      margin-inline-start: 8px;
    }
    .free-chip {
      padding: 0 6px;
      border-radius: 8px;
      background: color-mix(
        in srgb,
        var(--mat-sys-primary) 35%,
        var(--mat-sys-surface-container-low)
      );
      color: var(--mat-sys-on-surface);
      font-weight: 700;
    }
    .day-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin: 16px 0 8px;
    }
    h3 {
      margin: 0;
      font: var(--mat-sys-title-small);
    }
    .mine {
      display: flex;
      inline-size: 100%;
      margin-block-end: 8px;
      mat-button-toggle {
        flex: 1;
        min-inline-size: 0;
      }
      mat-icon {
        margin-inline-end: 4px;
        font-size: 20px;
        inline-size: 20px;
        block-size: 20px;
        vertical-align: -4px;
      }
      ::ng-deep .mat-button-toggle-label-content {
        padding-inline: 6px;
      }
    }
    .group {
      display: flex;
      align-items: center;
      gap: 6px;
      margin: 12px 0 6px;
      font: var(--mat-sys-label-large);
      color: var(--mat-sys-on-surface-variant);
    }
    .n {
      min-inline-size: 20px;
      padding: 0 6px;
      box-sizing: border-box;
      border-radius: 10px;
      background: var(--mat-sys-surface-container-high);
      font: var(--mat-sys-label-small);
      line-height: 20px;
      text-align: center;
    }
    .people {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin: 0;
      padding: 0 0 4px;
      list-style: none;
    }
    .people a {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 3px 10px 3px 3px;
      border-radius: 18px;
      background: var(--mat-sys-surface-container);
      color: var(--mat-sys-on-surface);
      font: var(--mat-sys-body-medium);
      text-decoration: none;
    }
    .people a:focus-visible {
      outline: 2px solid var(--mat-sys-primary);
    }
  `,
})
export class AvailabilityCalendar {
  protected readonly short = shortName;
  protected readonly weekdays = WEEKDAYS;
  protected readonly states = STATES;
  protected readonly stateMeta = STATE_META;

  private readonly data = inject(AvailabilityData);
  private readonly membersData = inject(MembersData);
  private readonly club = inject(ClubService);
  private readonly auth = inject(AuthService);
  private readonly notify = inject(NotifyService);

  protected readonly myId = computed(() => this.auth.user()?.id ?? null);
  private readonly today = localDate();
  private readonly thisWeek = weekStart();
  /** First day of the shown month ('YYYY-MM-01'). */
  protected readonly month = signal(this.today.slice(0, 8) + '01');
  protected readonly selected = signal(this.today);
  /** date → user id → state */
  private readonly answers = signal(new Map<string, Map<string, AvailabilityState>>());
  private readonly members = signal<MemberRow[]>([]);
  protected readonly loading = signal(false);
  protected readonly error = signal(false);
  protected readonly saving = signal(false);
  private seq = 0;

  protected readonly title = computed(() =>
    formatDate(this.month(), { month: 'long', year: 'numeric' }),
  );
  private readonly activeCount = computed(
    () => this.members().filter((m) => m.status === 'active').length,
  );

  /** Whole weeks (Monday first) covering the month. */
  protected readonly weeks = computed(() => {
    const first = this.month();
    const next = nextMonth(first);
    const start = addDays(first, 1 - isoWeekday(first));
    const last = addDays(next, -1);
    const end = addDays(last, 7 - isoWeekday(last));
    const me = this.myId();
    const weeks: Cell[][] = [];
    for (let d = start; d <= end; d = addDays(d, 1)) {
      if (isoWeekday(d) === 1) weeks.push([]);
      const day = this.answers().get(d);
      let available = 0;
      let maybe = 0;
      for (const s of day?.values() ?? []) {
        if (s === 'available') available++;
        else if (s === 'maybe') maybe++;
      }
      weeks.at(-1)!.push({
        date: d,
        day: Number(d.slice(8)),
        inMonth: d >= first && d < next,
        today: d === this.today,
        past: d < this.today,
        available,
        maybe,
        mine: (me && day?.get(me)) || null,
      });
    }
    return weeks;
  });

  protected readonly selectedLabel = computed(() =>
    formatDate(this.selected(), { weekday: 'long', day: 'numeric', month: 'long' }),
  );

  /** The selected day: my answer and everyone grouped by answer. */
  protected readonly day = computed(() => {
    const date = this.selected();
    const answers = this.answers().get(date) ?? new Map<string, AvailabilityState>();
    const week = addDays(date, 1 - isoWeekday(date));
    const people = this.members().filter((m) => m.status === 'active');
    const by = (s: AvailabilityState | null) =>
      people
        .filter((m) => (answers.get(m.user_id) ?? null) === s)
        .sort((a, b) => this.short(a.profile).localeCompare(this.short(b.profile)));
    const me = this.myId();
    return {
      week,
      editable: week >= this.thisWeek,
      mine: (me && answers.get(me)) || null,
      groups: [
        { key: 'available', label: 'Free', people: by('available') },
        { key: 'maybe', label: 'Maybe', people: by('maybe') },
        { key: 'unavailable', label: 'Busy', people: by('unavailable') },
        { key: 'none', label: 'No answer yet', people: by(null) },
      ],
    };
  });

  constructor() {
    effect(() => {
      this.month();
      untracked(() => void this.load());
    });
  }

  async load(): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId) return;
    const first = this.month();
    const seq = ++this.seq;
    this.loading.set(true);
    this.error.set(false);
    try {
      const fromMonday = addDays(first, 1 - isoWeekday(first));
      const last = addDays(nextMonth(first), -1);
      const toMonday = addDays(last, 1 - isoWeekday(last));
      const [weeks, members] = await Promise.all([
        this.data.range(clubId, fromMonday, toMonday),
        this.membersData.list(clubId, ['active', 'paused']),
      ]);
      if (seq !== this.seq) return;
      const map = new Map<string, Map<string, AvailabilityState>>();
      for (const w of weeks) {
        for (const r of w.rows) {
          const date = addDays(w.week_start, r.day - 1);
          if (!map.has(date)) map.set(date, new Map());
          map.get(date)!.set(r.user_id, r.state);
        }
      }
      this.answers.set(map);
      this.members.set(members);
    } catch (e) {
      console.error(e);
      if (seq === this.seq) this.error.set(true);
    } finally {
      if (seq === this.seq) this.loading.set(false);
    }
  }

  /** My answer for the selected day; tapping the current answer clears it. */
  protected async set(state: AvailabilityState): Promise<void> {
    const clubId = this.club.clubId();
    const me = this.myId();
    if (!clubId || !me || this.saving()) return;
    const date = this.selected();
    const before = this.answers().get(date)?.get(me) ?? null;
    const next = before === state ? null : state;
    this.put(date, me, next);
    this.saving.set(true);
    try {
      await this.data.setMyDay(clubId, date, next);
    } catch (e) {
      this.put(date, me, before);
      this.notify.error(e, 'Could not save your answer.');
    } finally {
      this.saving.set(false);
    }
  }

  private put(date: string, userId: string, state: AvailabilityState | null): void {
    const map = new Map(this.answers());
    const day = new Map(map.get(date) ?? []);
    if (state) day.set(userId, state);
    else day.delete(userId);
    map.set(date, day);
    this.answers.set(map);
  }

  protected heat(c: Cell): number {
    const n = this.activeCount();
    return n ? Math.min(1, (c.available + c.maybe / 2) / n) : 0;
  }

  protected move(delta: number): void {
    const m = delta > 0 ? nextMonth(this.month()) : prevMonth(this.month());
    this.month.set(m);
    this.selected.set(m === this.today.slice(0, 8) + '01' ? this.today : m);
  }

  protected label(c: Cell): string {
    const day = formatDate(c.date, { weekday: 'long', day: 'numeric', month: 'long' });
    const parts = [day, `${c.available} free`];
    if (c.maybe) parts.push(`${c.maybe} maybe`);
    if (c.mine) parts.push(`you: ${STATE_META[c.mine].label.toLowerCase()}`);
    return parts.join(', ');
  }
}

function nextMonth(first: string): string {
  const [y, m] = first.split('-').map(Number);
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
}

function prevMonth(first: string): string {
  const [y, m] = first.split('-').map(Number);
  return m === 1 ? `${y - 1}-12-01` : `${y}-${String(m - 1).padStart(2, '0')}-01`;
}
