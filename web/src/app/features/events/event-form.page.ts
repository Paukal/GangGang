import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { ClubService, displayName } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import {
  addDays,
  clubInstant,
  clubLocalParts,
  formatDate,
  localDate,
} from '../../shared/time/club-time';
import { PageState } from '../../shared/ui/page-state';
import { AvailabilityData } from '../availability/availability.data';
import { DAY_LONG } from '../availability/availability.model';
import { MembersData, type MemberRow } from '../members/members.data';
import { EventAccess, type CreateScope } from './event-access';
import { EventsData, type EventInput } from './events.data';
import { CATEGORIES, CATEGORY_META, type EventCategory, type EventView } from './events.model';

interface Suggestion {
  date: string;
  label: string;
  available: number;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ReactiveFormsModule,
    RouterLink,
    MatButtonModule,
    MatCardModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatSelectModule,
    PageState,
  ],
  template: `
    <header class="page-header">
      <h1>{{ id() ? 'Edit event' : 'New event' }}</h1>
    </header>

    @if (state() === 'loading') {
      <app-page-state kind="loading" />
    } @else if (state() === 'denied') {
      <app-page-state kind="empty" icon="lock" title="You can't create events right now">
        Events are created by the week's organizer or an administrator.
      </app-page-state>
    } @else if (state() === 'error') {
      <app-page-state kind="error" title="Couldn't load the event" (retry)="init()" />
    } @else {
      <mat-card appearance="outlined">
        <mat-card-content>
          <form [formGroup]="form" (ngSubmit)="save()" class="form">
            <mat-form-field>
              <mat-label>Type</mat-label>
              <mat-select formControlName="category">
                @for (c of categories(); track c) {
                  <mat-option [value]="c">{{ meta[c].label }}</mat-option>
                }
              </mat-select>
            </mat-form-field>

            <mat-form-field>
              <mat-label>Title</mat-label>
              <input matInput formControlName="title" maxlength="120" required />
            </mat-form-field>

            @if (suggestions().length && category() !== 'monthly_table') {
              <div class="suggest" role="group" aria-label="Suggested days">
                <span class="muted">Most available:</span>
                @for (s of suggestions(); track s.date) {
                  <button
                    type="button"
                    class="chip"
                    [class.on]="form.controls.date.value === s.date"
                    (click)="form.controls.date.setValue(s.date)"
                  >
                    {{ s.label }} · {{ s.available }}
                  </button>
                }
              </div>
            }

            <div class="row">
              <mat-form-field>
                <mat-label>Date</mat-label>
                <input
                  matInput
                  type="date"
                  formControlName="date"
                  [min]="minDate()"
                  [max]="maxDate()"
                  required
                />
                @if (scope()?.admin === false && scope()?.organizerWeek) {
                  <mat-hint>Within your organizing week</mat-hint>
                }
              </mat-form-field>
              <mat-form-field>
                <mat-label>Starts</mat-label>
                <input matInput type="time" formControlName="start" required />
              </mat-form-field>
              <mat-form-field>
                <mat-label>Ends (optional)</mat-label>
                <input matInput type="time" formControlName="end" />
              </mat-form-field>
            </div>
            @if (form.hasError('range')) {
              <p class="form-error" role="alert">{{ form.getError('range') }}</p>
            }

            <mat-form-field>
              <mat-label>Location</mat-label>
              <input matInput formControlName="location" maxlength="200" />
            </mat-form-field>

            @if (category() === 'monthly_table') {
              <mat-form-field>
                <mat-label>Host / moderator</mat-label>
                <mat-select formControlName="hostId">
                  <mat-option [value]="null">No host yet</mat-option>
                  @for (m of members(); track m.user_id) {
                    <mat-option [value]="m.user_id">{{ name(m) }}</mat-option>
                  }
                </mat-select>
              </mat-form-field>
            }

            <mat-form-field>
              <mat-label>Description</mat-label>
              <textarea matInput formControlName="description" rows="4" maxlength="4000"></textarea>
            </mat-form-field>

            <mat-form-field>
              <mat-label>Link (optional)</mat-label>
              <input matInput type="url" formControlName="externalUrl" placeholder="https://" />
              @if (form.controls.externalUrl.hasError('pattern')) {
                <mat-error>Start the link with https://</mat-error>
              }
            </mat-form-field>

            <div class="actions">
              <a mat-button [routerLink]="id() ? ['/events', id()] : ['/events']">Cancel</a>
              <button mat-flat-button type="submit" [disabled]="saving()">
                {{ saving() ? 'Saving…' : id() ? 'Save changes' : 'Create event' }}
              </button>
            </div>
          </form>
        </mat-card-content>
      </mat-card>
    }
  `,
  styles: `
    .form {
      display: grid;
      gap: 4px;
    }
    .row {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
      gap: 0 12px;
    }
    .suggest {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      margin-block-end: 12px;
    }
    .chip {
      padding: 6px 12px;
      border-radius: 8px;
      border: 1px solid var(--mat-sys-outline-variant);
      background: var(--mat-sys-surface);
      color: var(--mat-sys-on-surface);
      font: var(--mat-sys-label-large);
      cursor: pointer;
    }
    .chip.on {
      background: var(--mat-sys-secondary-container);
      color: var(--mat-sys-on-secondary-container);
      border-color: transparent;
    }
    .actions {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
    }
  `,
})
export class EventFormPage {
  private readonly data = inject(EventsData);
  private readonly access = inject(EventAccess);
  private readonly club = inject(ClubService);
  private readonly availability = inject(AvailabilityData);
  private readonly membersData = inject(MembersData);
  private readonly notify = inject(NotifyService);
  private readonly router = inject(Router);

  /** Route param when editing. */
  readonly id = input<string>();
  /** Optional ?category= preset for new events. */
  readonly category$ = input<string>(undefined, { alias: 'category' });

  protected readonly meta = CATEGORY_META;
  protected readonly name = (m: MemberRow) => displayName(m.profile);
  protected readonly state = signal<'loading' | 'ready' | 'denied' | 'error'>('loading');
  protected readonly saving = signal(false);
  protected readonly scope = signal<CreateScope | null>(null);
  protected readonly members = signal<MemberRow[]>([]);
  protected readonly suggestions = signal<Suggestion[]>([]);
  private readonly editing = signal<EventView | null>(null);
  // One idempotency key per form: a double tap or retried request creates one event.
  private readonly requestId = crypto.randomUUID();

  private readonly fb = inject(NonNullableFormBuilder);
  protected readonly form = this.fb.group(
    {
      category: this.fb.control<EventCategory>('weekly'),
      title: ['', [Validators.required, Validators.maxLength(120)]],
      date: ['', Validators.required],
      start: ['19:00', Validators.required],
      end: [''],
      location: [''],
      description: [''],
      externalUrl: ['', Validators.pattern(/^https?:\/\/\S+$/)],
      hostId: this.fb.control<string | null>(null),
    },
    {
      validators: (g) => {
        const { date, start } = g.getRawValue() as { date: string; start: string };
        if (!date || !start) return null;
        if (Date.parse(clubInstant(date, start)) < Date.now() - 3_600_000 && !this.editing())
          return { range: 'The event can’t start in the past.' };
        return null;
      },
    },
  );
  protected readonly category = toSignal(this.form.controls.category.valueChanges, {
    initialValue: 'weekly' as EventCategory,
  });

  protected readonly categories = computed(() => {
    const s = this.scope();
    const current = this.editing()?.category;
    if (s?.admin) return CATEGORIES;
    // Non-admins can't switch to/from Monthly Table.
    if (current === 'monthly_table') return ['monthly_table'] as EventCategory[];
    return CATEGORIES.filter((c) => c !== 'monthly_table');
  });
  protected readonly minDate = computed(() => {
    const s = this.scope();
    const today = localDate();
    if (s && !s.admin && s.organizerWeek && !this.isHost())
      return s.organizerWeek > today ? s.organizerWeek : today;
    return this.editing() ? '' : today;
  });
  protected readonly maxDate = computed(() => {
    const s = this.scope();
    return s && !s.admin && s.organizerWeek && !this.isHost() ? addDays(s.organizerWeek, 6) : '';
  });
  private readonly isHost = computed(() => {
    const e = this.editing();
    return (
      !!e && this.access.canManage(e) && !this.club.isAdmin() && e.category === 'monthly_table'
    );
  });

  constructor() {
    void this.init();
  }

  async init(): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId) return;
    this.state.set('loading');
    try {
      const [scope, members] = await Promise.all([
        this.access.createScope(),
        this.membersData.list(clubId, ['active', 'paused']),
      ]);
      this.scope.set(scope);
      this.members.set(members);

      const id = this.id();
      if (id) {
        const event = await this.data.get(id);
        if (!event || !this.access.canManage(event) || event.status === 'cancelled') {
          this.state.set('denied');
          return;
        }
        this.editing.set(event);
        const start = clubLocalParts(event.starts_at);
        this.form.setValue({
          category: event.category,
          title: event.title,
          date: start.date,
          start: start.time,
          end: event.ends_at ? clubLocalParts(event.ends_at).time : '',
          location: event.location,
          description: event.description,
          externalUrl: event.external_url ?? '',
          hostId: event.host_id,
        });
      } else {
        if (!scope.admin && !scope.organizerWeek) {
          this.state.set('denied');
          return;
        }
        const preset = this.category$();
        if (preset && (this.categories() as string[]).includes(preset))
          this.form.controls.category.setValue(preset as EventCategory);
        if (preset === 'monthly_table') this.form.controls.title.setValue('Monthly Table');
      }
      await this.loadSuggestions(clubId);
      this.state.set('ready');
    } catch (e) {
      console.error(e);
      this.state.set('error');
    }
  }

  /** The current week's most available days that are still ahead. */
  private async loadSuggestions(clubId: string): Promise<void> {
    try {
      const week = await this.availability.ensureCurrentWeek(clubId);
      const summary = await this.availability.getSummary(week.id);
      const today = localDate();
      this.suggestions.set(
        summary.top_days
          .map((d) => ({
            date: addDays(week.week_start, d - 1),
            label: `${DAY_LONG[d - 1].slice(0, 3)} ${formatDate(addDays(week.week_start, d - 1))}`,
            available: summary.days[d - 1].available,
          }))
          .filter((s) => s.date >= today && s.available > 0),
      );
    } catch (e) {
      console.warn('No availability suggestions', e);
    }
  }

  async save(): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    const startsAt = clubInstant(v.date, v.start);
    let endsAt: string | null = null;
    if (v.end) {
      // An end time before the start means it ends after midnight.
      const endDate = v.end <= v.start ? addDays(v.date, 1) : v.date;
      endsAt = clubInstant(endDate, v.end);
    }
    const input: EventInput = {
      category: v.category,
      title: v.title.trim(),
      description: v.description.trim(),
      startsAt,
      endsAt,
      location: v.location.trim(),
      externalUrl: v.externalUrl.trim() || null,
      hostId: v.category === 'monthly_table' ? v.hostId : null,
    };

    this.saving.set(true);
    try {
      const id = this.id();
      const saved = id
        ? await this.data.update(id, input)
        : await this.data.create(clubId, this.requestId, input);
      this.notify.success(id ? 'Event updated' : 'Event created');
      await this.router.navigate(['/events', saved.id], { replaceUrl: true });
    } catch (e) {
      this.notify.error(e, 'Could not save the event.');
    } finally {
      this.saving.set(false);
    }
  }
}
