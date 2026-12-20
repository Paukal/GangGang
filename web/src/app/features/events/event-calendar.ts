import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { ClubService } from '../../core/club.service';
import {
  addDays,
  clubInstant,
  clubLocalParts,
  formatDate,
  isoWeekday,
  localDate,
} from '../../shared/time/club-time';
import { PageState } from '../../shared/ui/page-state';
import { EventCard } from './event-card';
import { EventsData } from './events.data';
import type { EventView } from './events.model';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

interface Cell {
  date: string;
  day: number;
  inMonth: boolean;
  today: boolean;
  events: EventView[];
}

/** Month grid of events (club time). Tap a day to see its events under the grid. */
@Component({
  selector: 'app-event-calendar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule, MatIconModule, PageState, EventCard],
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
                [class.today]="c.today"
                [class.sel]="c.date === selected()"
                [attr.aria-selected]="c.date === selected()"
                [attr.aria-label]="label(c)"
                (click)="selected.set(c.date)"
              >
                <span class="num">{{ c.day }}</span>
                <span class="dots" aria-hidden="true">
                  @for (e of c.events.slice(0, 3); track e.id) {
                    <span class="dot" [class.cancelled]="e.status === 'cancelled'"></span>
                  }
                </span>
              </button>
            }
          </div>
        }
      </div>
      <h3 class="day-title">{{ selectedLabel() }}</h3>
      <div class="list">
        @for (e of selectedEvents(); track e.id) {
          <app-event-card [event]="e" [myId]="myId()" />
        } @empty {
          <p class="muted">Nothing on this day.</p>
        }
      </div>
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
      display: grid;
      justify-items: center;
      align-content: start;
      gap: 4px;
      min-block-size: 48px;
      padding: 6px 0;
      border: 0;
      border-radius: 12px;
      background: var(--mat-sys-surface-container-low);
      color: var(--mat-sys-on-surface);
      font: var(--mat-sys-body-medium);
      cursor: pointer;
    }
    .cell.out {
      background: none;
      color: var(--mat-sys-outline);
    }
    .cell.today .num {
      display: grid;
      place-items: center;
      inline-size: 26px;
      block-size: 26px;
      margin-block: -3px;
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
    .dots {
      display: flex;
      gap: 3px;
      min-block-size: 6px;
    }
    .dot {
      inline-size: 6px;
      block-size: 6px;
      border-radius: 50%;
      background: var(--mat-sys-tertiary);
    }
    .dot.cancelled {
      background: var(--mat-sys-outline);
    }
    .day-title {
      margin: 16px 0 8px;
      font: var(--mat-sys-title-small);
    }
    .list {
      display: grid;
      gap: 8px;
      padding-block-end: 16px;
    }
    .muted {
      margin: 0;
      color: var(--mat-sys-on-surface-variant);
    }
  `,
})
export class EventCalendar {
  readonly myId = input<string | null>(null);

  private readonly data = inject(EventsData);
  private readonly club = inject(ClubService);
  protected readonly weekdays = WEEKDAYS;

  private readonly today = localDate();
  /** First day of the shown month ('YYYY-MM-01'). */
  protected readonly month = signal(this.today.slice(0, 8) + '01');
  protected readonly selected = signal(this.today);
  private readonly events = signal<EventView[]>([]);
  protected readonly loading = signal(false);
  protected readonly error = signal(false);
  private seq = 0;

  protected readonly title = computed(() =>
    formatDate(this.month(), { month: 'long', year: 'numeric' }),
  );

  private readonly byDate = computed(() => {
    const map = new Map<string, EventView[]>();
    for (const e of this.events()) {
      const d = clubLocalParts(e.starts_at).date;
      map.set(d, [...(map.get(d) ?? []), e]);
    }
    return map;
  });

  /** Whole weeks (Monday first) covering the month. */
  protected readonly weeks = computed(() => {
    const first = this.month();
    const next = nextMonth(first);
    const start = addDays(first, 1 - isoWeekday(first));
    const last = addDays(next, -1);
    const end = addDays(last, 7 - isoWeekday(last));
    const weeks: Cell[][] = [];
    for (let d = start; d <= end; d = addDays(d, 1)) {
      if (isoWeekday(d) === 1) weeks.push([]);
      weeks.at(-1)!.push({
        date: d,
        day: Number(d.slice(8)),
        inMonth: d >= first && d < next,
        today: d === this.today,
        events: this.byDate().get(d) ?? [],
      });
    }
    return weeks;
  });

  protected readonly selectedEvents = computed(() => this.byDate().get(this.selected()) ?? []);
  protected readonly selectedLabel = computed(() =>
    formatDate(this.selected(), { weekday: 'long', day: 'numeric', month: 'long' }),
  );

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
      // Include the days of the neighbouring months that the grid shows.
      const from = clubInstant(addDays(first, 1 - isoWeekday(first)), '00:00');
      const to = clubInstant(addDays(nextMonth(first), 7), '00:00');
      const list = await this.data.between(clubId, from, to);
      if (seq === this.seq) this.events.set(list);
    } catch (e) {
      console.error(e);
      if (seq === this.seq) this.error.set(true);
    } finally {
      if (seq === this.seq) this.loading.set(false);
    }
  }

  protected move(delta: number): void {
    const m = delta > 0 ? nextMonth(this.month()) : prevMonth(this.month());
    this.month.set(m);
    // Keep today selected when coming back to this month, else the 1st.
    this.selected.set(m === this.today.slice(0, 8) + '01' ? this.today : m);
  }

  protected label(c: Cell): string {
    const day = formatDate(c.date, { weekday: 'long', day: 'numeric', month: 'long' });
    const n = c.events.length;
    return n ? `${day}, ${n} ${n === 1 ? 'event' : 'events'}` : day;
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
