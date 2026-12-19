import { RouterLink } from '@angular/router';
import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { displayName, shortName } from '../../core/club.service';
import { Avatar } from '../../shared/ui/avatar';
import { addDays, formatDate } from '../../shared/time/club-time';
import type { MemberRow } from '../members/members.data';
import {
  DAY_LONG,
  DAY_SHORT,
  DAYS,
  STATE_META,
  type AvailabilityRow,
  type AvailabilityState,
  type WeekSummary,
} from './availability.model';

/** Members × days grid with per-day totals and the best days highlighted. */
@Component({
  selector: 'app-week-matrix',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, MatIconModule, MatTooltipModule, Avatar],
  template: `
    <div class="scroll" role="region" aria-label="Group availability" tabindex="0">
      <table>
        <thead>
          <tr>
            <th scope="col" class="member">Member</th>
            @for (d of days; track d) {
              <th scope="col" [class.top]="isTop(d)">
                <span class="day">{{ dayShort[d - 1] }}</span>
                <span class="date">{{ dates()[d - 1] }}</span>
              </th>
            }
          </tr>
        </thead>
        <tbody>
          @for (m of members(); track m.user_id) {
            <tr [class.me]="m.user_id === myUserId()">
              <th scope="row" class="member">
                <a class="who" [routerLink]="['/members', m.user_id]">
                  <app-avatar
                    [path]="m.profile.avatar_path"
                    [url]="m.profile.avatar_url"
                    [name]="name(m)"
                    [size]="28"
                  />
                  <span class="name">{{ short(m.profile) }}</span>
                </a>
              </th>
              @for (d of days; track d) {
                @let state = grid().get(m.user_id)?.[d];
                <td [class.top]="isTop(d)">
                  @if (state) {
                    <mat-icon
                      [class.available]="state === 'available'"
                      [class.maybe]="state === 'maybe'"
                      [class.unavailable]="state === 'unavailable'"
                      [matTooltip]="dayLong[d - 1] + ': ' + meta[state].label"
                      [attr.aria-label]="dayLong[d - 1] + ': ' + meta[state].label"
                    >
                      {{ meta[state].icon }}
                    </mat-icon>
                  } @else {
                    <span class="none" [attr.aria-label]="dayLong[d - 1] + ': no answer'">·</span>
                  }
                </td>
              }
            </tr>
          }
        </tbody>
        @if (summary(); as s) {
          <tfoot>
            <tr>
              <th scope="row" class="member">Available</th>
              @for (d of days; track d) {
                <td [class.top]="isTop(d)">
                  <strong>{{ s.days[d - 1].available }}</strong>
                  @if (s.days[d - 1].maybe) {
                    <span class="maybe-count">+{{ s.days[d - 1].maybe }}?</span>
                  }
                </td>
              }
            </tr>
          </tfoot>
        }
      </table>
    </div>
    <p class="legend muted">
      <span>
        <mat-icon class="available">check_circle</mat-icon>
        available
      </span>
      <span>
        <mat-icon class="maybe">help</mat-icon>
        maybe
      </span>
      <span>
        <mat-icon class="unavailable">cancel</mat-icon>
        unavailable
      </span>
      <span>
        <span class="top-swatch"></span>
        best day
      </span>
    </p>
  `,
  styleUrl: './week-matrix.scss',
})
export class WeekMatrix {
  readonly weekStart = input.required<string>();
  readonly members = input.required<MemberRow[]>();
  readonly rows = input.required<AvailabilityRow[]>();
  readonly summary = input<WeekSummary | null>(null);
  readonly myUserId = input<string | null>(null);

  protected readonly days = DAYS;
  protected readonly dayShort = DAY_SHORT;
  protected readonly dayLong = DAY_LONG;
  protected readonly meta = STATE_META;
  protected readonly name = (m: MemberRow) => displayName(m.profile);
  protected readonly short = shortName;

  protected readonly dates = computed(() =>
    DAYS.map((d) => formatDate(addDays(this.weekStart(), d - 1), { day: 'numeric' })),
  );

  protected readonly grid = computed(() => {
    const map = new Map<string, Record<number, AvailabilityState>>();
    for (const r of this.rows()) {
      const entry = map.get(r.user_id) ?? {};
      entry[r.day] = r.state;
      map.set(r.user_id, entry);
    }
    return map;
  });

  private readonly topDays = computed(() => new Set(this.summary()?.top_days ?? []));
  protected isTop(day: number): boolean {
    return this.topDays().has(day);
  }
}
