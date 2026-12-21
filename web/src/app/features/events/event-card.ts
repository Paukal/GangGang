import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatIconModule } from '@angular/material/icon';
import { formatClubInstant } from '../../shared/time/club-time';
import {
  CATEGORY_META,
  RSVP_META,
  formatEventWhen,
  rsvpCounts,
  type EventView,
} from './events.model';

/** Compact, tappable event row: date badge, title, time/place, RSVP counts. */
@Component({
  selector: 'app-event-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, MatIconModule],
  template: `
    @let e = event();
    <a class="card" [routerLink]="['/events', e.id]" [class.cancelled]="e.status === 'cancelled'">
      <span class="date" aria-hidden="true">
        <span class="day">{{ day() }}</span>
        <span class="month">{{ month() }}</span>
      </span>
      <span class="body">
        <span class="title">
          <mat-icon class="cat" [attr.aria-label]="meta().label">{{ meta().icon }}</mat-icon>
          <strong>{{ e.title }}</strong>
          @if (e.pinned) {
            <mat-icon class="pin" aria-label="Pinned">push_pin</mat-icon>
          }
          @if (e.status === 'cancelled') {
            <span class="badge warn">Cancelled</span>
          }
        </span>
        <span class="muted">
          {{ when() }}
          @if (e.location) {
            · {{ e.location }}
          }
        </span>
        <span class="muted small">
          {{ counts().attending }} going
          @if (counts().maybe) {
            · {{ counts().maybe }} maybe
          }
          @if (myRsvp(); as r) {
            ·
            <span class="mine">you: {{ rsvpLabel[r].short }}</span>
          }
          @if (e.photos?.[0]?.count; as n) {
            · 📷 {{ n }}
          }
        </span>
      </span>
      <mat-icon class="chev" aria-hidden="true">chevron_right</mat-icon>
    </a>
  `,
  styles: `
    .card {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 12px 16px;
      border-radius: 16px;
      border: 1px solid var(--mat-sys-outline-variant);
      background: var(--mat-sys-surface);
      color: inherit;
      text-decoration: none;
    }
    .card:hover {
      background: var(--mat-sys-surface-container-low);
    }
    .card:focus-visible {
      outline: 2px solid var(--mat-sys-primary);
    }
    .pin {
      font-size: 18px;
      inline-size: 18px;
      block-size: 18px;
      color: var(--mat-sys-primary);
    }
    .cancelled .title strong {
      text-decoration: line-through;
    }
    .date {
      display: grid;
      place-items: center;
      inline-size: 48px;
      block-size: 52px;
      flex: none;
      border-radius: 12px;
      background: var(--mat-sys-primary-container);
      color: var(--mat-sys-on-primary-container);
    }
    .day {
      font: var(--mat-sys-title-large);
      line-height: 1;
    }
    .month {
      font: var(--mat-sys-label-small);
      text-transform: uppercase;
    }
    .body {
      display: grid;
      gap: 2px;
      flex: 1;
      min-inline-size: 0;
    }
    .title {
      display: flex;
      align-items: center;
      gap: 6px;
      min-inline-size: 0;
    }
    .title strong {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .cat {
      font-size: 18px;
      inline-size: 18px;
      block-size: 18px;
      color: var(--mat-sys-primary);
      flex: none;
    }
    .small {
      font: var(--mat-sys-body-small);
    }
    .mine {
      color: var(--mat-sys-primary);
    }
    .badge {
      padding: 1px 8px;
      border-radius: 8px;
      font: var(--mat-sys-label-small);
      background: var(--mat-sys-error-container);
      color: var(--mat-sys-on-error-container);
      flex: none;
    }
    .chev {
      color: var(--mat-sys-on-surface-variant);
    }
  `,
})
export class EventCard {
  readonly event = input.required<EventView>();
  readonly myId = input<string | null>(null);

  protected readonly rsvpLabel = RSVP_META;
  protected readonly meta = computed(() => CATEGORY_META[this.event().category]);
  protected readonly day = computed(() =>
    formatClubInstant(this.event().starts_at, { day: 'numeric' }),
  );
  protected readonly month = computed(() =>
    formatClubInstant(this.event().starts_at, { month: 'short' }),
  );
  protected readonly when = computed(() => formatEventWhen(this.event()));
  protected readonly counts = computed(() => rsvpCounts(this.event().attendance));
  protected readonly myRsvp = computed(
    () => this.event().attendance.find((a) => a.user_id === this.myId())?.rsvp ?? null,
  );
}
