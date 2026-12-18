import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { AuthService } from '../../core/auth.service';
import { ClubService, displayName } from '../../core/club.service';
import { formatClubInstant } from '../../shared/time/club-time';
import { PageState } from '../../shared/ui/page-state';
import { EventCard } from './event-card';
import { EventsData } from './events.data';
import { isOver, type EventView, type Topic } from './events.model';

type MonthlyTable = EventView & { topics: Pick<Topic, 'id' | 'title' | 'selected'>[] };

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, MatButtonModule, MatCardModule, MatIconModule, PageState, EventCard],
  template: `
    <header class="page-header row">
      <div>
        <h1>Monthly Table</h1>
        <p class="muted">Food, drinks and prepared discussions</p>
      </div>
      @if (club.isAdmin()) {
        <a mat-flat-button routerLink="/events/new" [queryParams]="{ category: 'monthly_table' }">
          <mat-icon>add</mat-icon>
          Plan one
        </a>
      }
    </header>

    @if (error()) {
      <app-page-state kind="error" title="Couldn't load Monthly Tables" (retry)="load()" />
    } @else if (tables(); as all) {
      <h2 class="section">Next</h2>
      @if (next(); as list) {
        @for (e of list; track e.id) {
          <app-event-card [event]="e" [myId]="myId()" />
        } @empty {
          <app-page-state kind="empty" icon="restaurant" title="No Monthly Table planned">
            @if (club.isAdmin()) {
              Plan the next one and pick a host.
            } @else {
              An administrator will plan the next one.
            }
          </app-page-state>
        }
      }

      <h2 class="section">Archive</h2>
      @for (e of archive(); track e.id) {
        <mat-card appearance="outlined">
          <mat-card-header>
            <mat-card-title>
              <a [routerLink]="['/events', e.id]">{{ e.title }}</a>
            </mat-card-title>
            <mat-card-subtitle>
              {{ date(e.starts_at) }}
              @if (e.host) {
                · hosted by {{ name(e.host) }}
              }
              @if (e.status === 'cancelled') {
                · cancelled
              }
            </mat-card-subtitle>
          </mat-card-header>
          <mat-card-content>
            @let picked = selectedTopics(e);
            @if (picked.length) {
              <ul class="topics">
                @for (t of picked; track t.id) {
                  <li>{{ t.title }}</li>
                }
              </ul>
            } @else {
              <span class="muted">No topics recorded.</span>
            }
          </mat-card-content>
        </mat-card>
      } @empty {
        <p class="muted">Past Monthly Tables and their topics will appear here.</p>
      }
    } @else {
      <app-page-state kind="loading" />
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .row {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
    }
    .section {
      font: var(--mat-sys-title-medium);
      margin: 16px 0 4px;
    }
    .topics {
      margin: 0;
      padding-inline-start: 20px;
    }
    mat-card-title a {
      color: inherit;
    }
  `,
})
export class MonthlyTablePage {
  private readonly data = inject(EventsData);
  private readonly auth = inject(AuthService);
  protected readonly club = inject(ClubService);

  protected readonly tables = signal<MonthlyTable[] | null>(null);
  protected readonly error = signal(false);
  protected readonly myId = computed(() => this.auth.user()?.id ?? null);
  protected readonly name = displayName;
  protected readonly next = computed(() =>
    (this.tables() ?? [])
      .filter((e) => !isOver(e) && e.status === 'scheduled')
      .sort((a, b) => a.starts_at.localeCompare(b.starts_at)),
  );
  protected readonly archive = computed(() => (this.tables() ?? []).filter((e) => isOver(e)));
  protected readonly date = (iso: string) =>
    formatClubInstant(iso, { day: 'numeric', month: 'long', year: 'numeric' });

  constructor() {
    void this.load();
  }

  protected selectedTopics(e: MonthlyTable): Pick<Topic, 'id' | 'title' | 'selected'>[] {
    return e.topics.filter((t) => t.selected);
  }

  async load(): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId) return;
    this.error.set(false);
    try {
      this.tables.set(await this.data.monthlyTables(clubId));
    } catch (e) {
      console.error(e);
      this.error.set(true);
    }
  }
}
