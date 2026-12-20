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
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { debounceTime } from 'rxjs';
import { AuthService } from '../../core/auth.service';
import { ClubService, shortName } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import {
  addDays,
  formatClubInstant,
  formatDate,
  formatWeekRange,
  isoWeekNumber,
  isoWeekday,
  weekStart,
} from '../../shared/time/club-time';
import { PageState } from '../../shared/ui/page-state';
import { MembersData, type MemberRow } from '../members/members.data';
import { AvailabilityData } from './availability.data';
import {
  DAY_LONG,
  DAY_SHORT,
  DAYS,
  MOODS,
  STATES,
  STATE_META,
  moodEmoji,
  weekPhase,
  type AvailabilityRow,
  type AvailabilityState,
  type DayDraft,
  type MoodDraft,
  type MoodRow,
  type Week,
  type WeekSummary,
} from './availability.model';
import { WeekMatrix } from './week-matrix';
import { AvailabilityCalendar } from './availability-calendar';

const emptyDays = (): DayDraft => ({
  1: null,
  2: null,
  3: null,
  4: null,
  5: null,
  6: null,
  7: null,
});
const isMonday = (s: string | undefined): s is string =>
  !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && isoWeekday(s) === 1;

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    RouterLink,
    MatButtonModule,
    MatButtonToggleModule,
    MatCardModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatSlideToggleModule,
    PageState,
    WeekMatrix,
    AvailabilityCalendar,
  ],
  templateUrl: './availability.page.html',
  styleUrl: './availability.page.scss',
})
export class AvailabilityPage {
  protected readonly short = shortName;
  private readonly data = inject(AvailabilityData);
  private readonly membersData = inject(MembersData);
  private readonly club = inject(ClubService);
  private readonly auth = inject(AuthService);
  private readonly notify = inject(NotifyService);
  private readonly router = inject(Router);

  /** `?week=YYYY-MM-DD` (a Monday); defaults to the current week. */
  readonly week = input<string>();
  /** `?view=calendar`: the month calendar instead of one week. */
  readonly view = input<string>();
  protected readonly isCalendar = computed(() => this.view() === 'calendar');

  protected setView(v: 'week' | 'calendar'): void {
    void this.router.navigate([], {
      queryParams: { view: v === 'calendar' ? 'calendar' : null, week: null },
      replaceUrl: true,
    });
  }

  protected readonly days = DAYS;
  protected readonly dayShort = DAY_SHORT;
  protected readonly dayLong = DAY_LONG;
  protected readonly states = STATES;
  protected readonly stateMeta = STATE_META;
  protected readonly moods = MOODS;
  protected readonly moodEmoji = moodEmoji;

  protected readonly currentWeek = weekStart();
  protected readonly ws = computed(() => (isMonday(this.week()) ? this.week()! : this.currentWeek));
  protected readonly isCurrent = computed(() => this.ws() === this.currentWeek);
  protected readonly title = computed(
    () => `Week ${isoWeekNumber(this.ws())} · ${formatWeekRange(this.ws())}`,
  );
  /** Any future week can be opened and filled in early. */
  protected readonly canGoNext = computed(() => true);
  /** Days can be answered for this week and any future week. */
  protected readonly editable = computed(() => {
    const p = this.phase();
    return p === 'open' || p === 'upcoming';
  });
  protected readonly startsOn = computed(() => formatDate(this.ws()));

  protected readonly loading = signal(true);
  protected readonly loadError = signal(false);
  protected readonly weekRec = signal<Week | null>(null);
  protected readonly rows = signal<AvailabilityRow[]>([]);
  protected readonly moodRows = signal<MoodRow[]>([]);
  protected readonly summary = signal<WeekSummary | null>(null);
  protected readonly members = signal<MemberRow[]>([]);

  protected readonly draft = signal<DayDraft>(emptyDays());
  protected readonly mood = signal<MoodDraft>({ score: null, comment: '', visible: true });
  protected readonly dirty = signal(false);
  protected readonly saving = signal(false);

  protected readonly myId = computed(() => this.auth.user()?.id ?? null);
  protected readonly phase = computed(() => {
    const w = this.weekRec();
    return w ? weekPhase(w) : null;
  });
  protected readonly deadline = computed(() => {
    const w = this.weekRec();
    return w ? formatClubInstant(w.deadline_at) : '';
  });
  protected readonly pastDeadline = computed(() => {
    const w = this.weekRec();
    return !!w && Date.now() >= Date.parse(w.deadline_at);
  });
  protected readonly submitted = computed(() => this.rows().some((r) => r.user_id === this.myId()));
  protected readonly complete = computed(() => DAYS.every((d) => this.draft()[d] !== null));
  protected readonly sharedMoods = computed(() =>
    this.moodRows()
      .filter((m) => m.is_visible || m.user_id === this.myId())
      .map((m) => ({ ...m, member: this.members().find((x) => x.user_id === m.user_id) }))
      .sort((a, b) => b.score - a.score),
  );

  private loadToken = 0;

  constructor() {
    effect(() => {
      const ws = this.ws();
      untracked(() => void this.load(ws));
    });

    // Live updates while the page is open (also refetches after reconnects).
    effect((onCleanup) => {
      const week = this.weekRec();
      if (!week) return;
      const sub = this.data
        .changes(week.id)
        .pipe(debounceTime(400))
        .subscribe(() => void this.refresh());
      onCleanup(() => sub.unsubscribe());
    });
  }

  protected dayDate(day: number): string {
    return formatDate(addDays(this.ws(), day - 1));
  }

  protected goTo(delta: number): void {
    const target = addDays(this.ws(), delta * 7);
    void this.router.navigate([], {
      queryParams: { week: target === this.currentWeek ? null : target },
    });
  }

  protected setDay(day: number, state: AvailabilityState): void {
    this.draft.update((d) => ({ ...d, [day]: state }));
    this.dirty.set(true);
  }

  protected setAll(state: AvailabilityState): void {
    this.draft.set(Object.fromEntries(DAYS.map((d) => [d, state])) as DayDraft);
    this.dirty.set(true);
  }

  /** Future weeks: copy my answers from this week. */
  protected sameAsThisWeek(): Promise<void> {
    return this.copyFrom(this.currentWeek, "You haven't filled in this week yet.");
  }

  /** This week: copy my answers from last week (Submit saves them). */
  protected sameAsLastWeek(): Promise<void> {
    return this.copyFrom(addDays(this.ws(), -7), "You didn't fill in last week.");
  }

  private async copyFrom(weekStart: string, missing: string): Promise<void> {
    const clubId = this.club.clubId();
    const me = this.myId();
    if (!clubId || !me) return;
    try {
      const days = await this.data.myDays(clubId, weekStart, me);
      if (!days) {
        this.notify.success(missing);
        return;
      }
      this.draft.set(Object.fromEntries(DAYS.map((d) => [d, days[d] ?? null])) as DayDraft);
      this.dirty.set(true);
    } catch (e) {
      this.notify.error(e, 'Could not copy those answers.');
    }
  }

  protected toggleMood(score: number): void {
    this.mood.update((m) => ({ ...m, score: m.score === score ? null : score }));
    this.dirty.set(true);
  }

  protected patchMood(patch: Partial<MoodDraft>): void {
    this.mood.update((m) => ({ ...m, ...patch }));
    this.dirty.set(true);
  }

  async save(): Promise<void> {
    const week = this.weekRec();
    if (!week || !this.complete()) return;
    this.saving.set(true);
    try {
      await this.data.submit(week.id, this.draft(), this.mood());
      this.dirty.set(false);
      this.notify.success(this.submitted() ? 'Availability updated' : 'Availability submitted');
      await this.refresh();
    } catch (e) {
      this.notify.error(e, 'Could not save your availability.');
    } finally {
      this.saving.set(false);
    }
  }

  protected discard(): void {
    this.dirty.set(false);
    this.resetDrafts();
  }

  async load(ws: string): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId) return;
    const token = ++this.loadToken;
    this.loading.set(true);
    this.loadError.set(false);
    this.dirty.set(false);
    try {
      const [week, members] = await Promise.all([
        ws === this.currentWeek
          ? this.data.ensureCurrentWeek(clubId)
          : ws > this.currentWeek
            ? this.data.ensureFutureWeek(clubId, ws)
            : this.data.getWeek(clubId, ws),
        this.members().length
          ? Promise.resolve(this.members())
          : this.membersData.list(clubId, ['active', 'paused']),
      ]);
      if (token !== this.loadToken) return;
      this.members.set(members);
      this.weekRec.set(week);
      if (week) {
        await this.fetchWeekData(week.id, token);
      } else {
        this.rows.set([]);
        this.moodRows.set([]);
        this.summary.set(null);
        this.resetDrafts();
      }
    } catch (e) {
      console.error(e);
      if (token === this.loadToken) this.loadError.set(true);
    } finally {
      if (token === this.loadToken) this.loading.set(false);
    }
  }

  private async refresh(): Promise<void> {
    const week = this.weekRec();
    if (!week) return;
    try {
      await this.fetchWeekData(week.id, this.loadToken);
    } catch (e) {
      console.error(e); // keep showing the last good data; next change retries
    }
  }

  private async fetchWeekData(weekId: string, token: number): Promise<void> {
    const [rows, moods, summary] = await Promise.all([
      this.data.getAvailability(weekId),
      this.data.getMoods(weekId),
      this.data.getSummary(weekId),
    ]);
    if (token !== this.loadToken) return;
    this.rows.set(rows);
    this.moodRows.set(moods);
    this.summary.set(summary);
    if (!this.dirty()) this.resetDrafts();
  }

  private resetDrafts(): void {
    const me = this.myId();
    const draft = emptyDays();
    for (const r of this.rows()) if (r.user_id === me) draft[r.day] = r.state;
    this.draft.set(draft);

    const myMood = this.moodRows().find((m) => m.user_id === me);
    this.mood.set({
      score: myMood?.score ?? null,
      comment: myMood?.comment ?? '',
      visible: myMood?.is_visible ?? this.club.membership()?.mood_visible_default ?? true,
    });
  }
}
