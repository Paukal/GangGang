import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { ClubService, displayName } from '../../core/club.service';
import { MembersData } from '../members/members.data';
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
import { EventAccess, type CreateScope } from './event-access';
import { EventsData, type EventInput } from './events.data';
import { MatDialog } from '@angular/material/dialog';
import { LocationCard } from '../chat/location-card';
import {
  SpotPickerDialog,
  type Spot,
  type SpotPickerData,
  type SpotPickerResult,
} from './spot-picker.dialog';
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
    MatCheckboxModule,
    MatFormFieldModule,
    MatIconModule,
    LocationCard,
    MatInputModule,
    MatSelectModule,
    PageState,
  ],
  template: `
    <header class="page-header">
      <h1>{{ id() ? 'Edit event' : pastMode() ? 'Add a past event' : 'New event' }}</h1>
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

            @if (suggestions().length) {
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
            @if (scope()?.admin === false && scope()?.organizerFrom) {
              <p class="muted small field-note">Within your organizing turn</p>
            } @else if (inPast()) {
              <p class="muted small field-note">Already happened: no notifications or chat post</p>
            }
            @if (form.hasError('range')) {
              <p class="form-error" role="alert">{{ form.getError('range') }}</p>
            }

            <mat-form-field>
              <mat-label>Location</mat-label>
              <input matInput formControlName="location" maxlength="200" />
            </mat-form-field>

            <div class="spot">
              @if (spot(); as s) {
                <app-location-card label="Check-in spot" [lat]="s.lat" [lng]="s.lng" />
              }
              <button mat-stroked-button type="button" (click)="pickSpot()">
                <mat-icon>pin_drop</mat-icon>
                {{ spot() ? 'Change the spot on the map' : 'Add the spot on the map' }}
              </button>
              <p class="muted small field-note">
                Optional. While the event is on, people who open GangGang there are checked in
                automatically.
              </p>
            </div>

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

            @if (scope()?.admin && people().length) {
              <mat-form-field subscriptSizing="dynamic" class="organizer">
                <mat-label>Organizer</mat-label>
                <mat-select formControlName="organizer">
                  @for (m of people(); track m.user_id) {
                    <mat-option [value]="m.user_id">{{ m.name }}</mat-option>
                  }
                </mat-select>
                <mat-hint>
                  Who organized it: they can manage the event and confirm who came.
                </mat-hint>
              </mat-form-field>
            }

            @if (scope()?.admin) {
              <div class="pin">
                <mat-checkbox formControlName="pinned">Pinned event</mat-checkbox>
                <span class="muted small">
                  Shown at the top of everyone's Home screen under Upcoming events.
                </span>
              </div>
            }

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
    .organizer {
      margin-block-end: 12px;
    }
    .field-note {
      margin: -12px 0 16px;
    }
    .spot {
      display: grid;
      justify-items: start;
      gap: 8px;
      margin-block-end: 16px;
    }
    .spot .field-note {
      margin: 0;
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
    .pin {
      display: grid;
      margin-block: 0 12px;
    }
    .pin .small {
      padding-inline-start: 44px;
      font: var(--mat-sys-body-small);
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
  private readonly notify = inject(NotifyService);
  private readonly router = inject(Router);
  private readonly dialog = inject(MatDialog);
  /** Where the event is on the map (null = not set). */
  protected readonly spot = signal<Spot | null>(null);

  /** Route param when editing. */
  readonly id = input<string>();
  /** Optional ?category= preset for new events. */
  readonly category$ = input<string>(undefined, { alias: 'category' });
  /** ?past=1 from Events → Past: an event that already happened (admins). */
  readonly past = input<string>();
  protected readonly pastMode = computed(() => !!this.past() && !this.id());

  protected readonly meta = CATEGORY_META;
  protected readonly state = signal<'loading' | 'ready' | 'denied' | 'error'>('loading');
  protected readonly saving = signal(false);
  protected readonly scope = signal<CreateScope | null>(null);
  protected readonly suggestions = signal<Suggestion[]>([]);
  private readonly editing = signal<EventView | null>(null);
  /** Admins: members to pick the organizer from. */
  protected readonly people = signal<{ user_id: string; name: string }[]>([]);
  private readonly membersData = inject(MembersData);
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
      pinned: [false],
      organizer: [''],
    },
    {
      validators: (g) => {
        const { date, start } = g.getRawValue() as { date: string; start: string };
        if (!date || !start) return null;
        // Admins can add events that already happened (for the history and photos).
        if (
          Date.parse(clubInstant(date, start)) < Date.now() - 3_600_000 &&
          !this.editing() &&
          !this.club.isAdmin()
        )
          return { range: 'The event can’t start in the past.' };
        return null;
      },
    },
  );
  protected readonly category = toSignal(this.form.controls.category.valueChanges, {
    initialValue: 'weekly' as EventCategory,
  });

  protected readonly categories = computed(() => CATEGORIES);
  private readonly when = toSignal(this.form.valueChanges, {
    initialValue: this.form.getRawValue(),
  });
  protected readonly inPast = computed(() => {
    const { date, start } = this.when();
    return !!date && !!start && Date.parse(clubInstant(date, start)) < Date.now() - 3_600_000;
  });
  protected readonly minDate = computed(() => {
    const s = this.scope();
    const today = localDate();
    if (s && !s.admin && s.organizerFrom) return s.organizerFrom > today ? s.organizerFrom : today;
    return this.editing() || s?.admin ? '' : today;
  });
  protected readonly maxDate = computed(() => {
    const s = this.scope();
    return s && !s.admin && s.organizerTo ? s.organizerTo : '';
  });

  constructor() {
    void this.init();
  }

  async init(): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId) return;
    this.state.set('loading');
    try {
      const scope = await this.access.createScope();
      this.scope.set(scope);

      const id = this.id();
      if (id) {
        const event = await this.data.get(id);
        if (!event || !this.access.canManage(event) || event.status === 'cancelled') {
          this.state.set('denied');
          return;
        }
        this.editing.set(event);
        this.spot.set(
          event.lat != null && event.lng != null ? { lat: event.lat, lng: event.lng } : null,
        );
        const start = clubLocalParts(event.starts_at);
        this.form.setValue({
          category: event.category === 'monthly_table' ? 'other' : event.category,
          title: event.title,
          date: start.date,
          start: start.time,
          end: event.ends_at ? clubLocalParts(event.ends_at).time : '',
          location: event.location,
          description: event.description,
          externalUrl: event.external_url ?? '',
          pinned: event.pinned,
          organizer: event.organizer_id ?? '',
        });
      } else {
        if (!scope.admin && !scope.organizerFrom) {
          this.state.set('denied');
          return;
        }
        const preset = this.category$();
        if (preset && (this.categories() as string[]).includes(preset))
          this.form.controls.category.setValue(preset as EventCategory);
      }
      if (scope.admin) {
        const list = await this.membersData.list(clubId, ['active', 'paused']).catch(() => []);
        this.people.set(list.map((m) => ({ user_id: m.user_id, name: displayName(m.profile) })));
        if (!this.form.controls.organizer.value)
          this.form.controls.organizer.setValue(this.club.profile()?.id ?? '');
      }
      await this.loadSuggestions(clubId);
      // New event: start on the best day, so the organizer only adds a title and place.
      // A past event starts on yesterday instead.
      const best = this.suggestions()[0];
      if (this.pastMode() && scope.admin && !this.form.controls.date.value)
        this.form.controls.date.setValue(addDays(localDate(), -1));
      else if (!this.editing() && best && !this.form.controls.date.value)
        this.form.controls.date.setValue(best.date);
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

  protected pickSpot(): void {
    this.dialog
      .open<SpotPickerDialog, SpotPickerData, SpotPickerResult>(SpotPickerDialog, {
        data: { spot: this.spot() },
        width: '520px',
        maxWidth: '96vw',
      })
      .afterClosed()
      .subscribe((r) => {
        if (r === 'remove') this.spot.set(null);
        else if (r) this.spot.set(r);
      });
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
    };

    this.saving.set(true);
    try {
      const id = this.id();
      const saved = id
        ? await this.data.update(id, input)
        : await this.data.create(clubId, this.requestId, input);
      // Organizer and pinning are separate admin-only calls; skipped when nothing changed.
      if (this.club.isAdmin() && v.organizer && v.organizer !== saved.organizer_id) {
        await this.data.setOrganizer(saved.id, v.organizer);
      }
      if (this.club.isAdmin() && v.pinned !== saved.pinned) {
        await this.data.setPinned(saved.id, v.pinned);
      }
      const spot = this.spot();
      if (spot?.lat !== (saved.lat ?? undefined) || spot?.lng !== (saved.lng ?? undefined)) {
        await this.data.setSpot(saved.id, spot?.lat ?? null, spot?.lng ?? null);
      }
      this.notify.success(id ? 'Event updated' : 'Event created');
      await this.router.navigate(['/events', saved.id], { replaceUrl: true });
    } catch (e) {
      this.notify.error(e, 'Could not save the event.');
    } finally {
      this.saving.set(false);
    }
  }
}
