import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatTabsModule } from '@angular/material/tabs';
import { AuthService } from '../../core/auth.service';
import { ClubService } from '../../core/club.service';
import { PageState } from '../../shared/ui/page-state';
import { EventAccess, type CreateScope } from './event-access';
import { EventCard } from './event-card';
import { EventCalendar } from './event-calendar';
import { EventsData } from './events.data';
import type { EventView } from './events.model';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    MatButtonModule,
    MatIconModule,
    MatTabsModule,
    PageState,
    EventCard,
    EventCalendar,
  ],
  template: `
    <header class="page-header row">
      <div>
        <h1>Events</h1>
        <p class="muted">Meets, trips and more</p>
      </div>
      @if (canCreate()) {
        <a mat-flat-button routerLink="/events/new">
          <mat-icon>add</mat-icon>
          New event
        </a>
      }
    </header>

    <mat-tab-group mat-stretch-tabs="false" (selectedIndexChange)="onTab($event)">
      <mat-tab label="Upcoming">
        <div class="list">
          @if (error()) {
            <app-page-state kind="error" title="Couldn't load events" (retry)="load()" />
          } @else if (upcoming(); as list) {
            @for (e of list; track e.id) {
              <app-event-card [event]="e" [myId]="myId()" />
            } @empty {
              <app-page-state kind="empty" icon="celebration" title="Nothing planned yet">
                @if (canCreate()) {
                  You can create this week's event.
                } @else {
                  The week's organizer will post the next meet here.
                }
              </app-page-state>
            }
          } @else {
            <app-page-state kind="loading" />
          }
        </div>
      </mat-tab>
      <mat-tab label="Past">
        <div class="list">
          @if (scope()?.admin) {
            <a
              mat-stroked-button
              class="add-past"
              routerLink="/events/new"
              [queryParams]="{ past: 1 }"
            >
              <mat-icon>history</mat-icon>
              Add a past event
            </a>
          }
          @if (past(); as list) {
            @for (e of list; track e.id) {
              <app-event-card [event]="e" [myId]="myId()" />
            } @empty {
              <app-page-state kind="empty" icon="history" title="No past events yet" />
            }
            @if (morePast()) {
              <button mat-button type="button" (click)="loadPast(true)" [disabled]="loadingPast()">
                Show older
              </button>
            }
          } @else {
            <app-page-state kind="loading" />
          }
        </div>
      </mat-tab>
      <mat-tab label="Calendar">
        <ng-template matTabContent>
          <app-event-calendar [myId]="myId()" />
        </ng-template>
      </mat-tab>
    </mat-tab-group>
  `,
  styles: `
    .row {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
    }
    .list {
      display: grid;
      gap: 8px;
      padding-block: 16px;
    }
    .add-past {
      justify-self: start;
    }
  `,
})
export class EventsPage {
  private readonly data = inject(EventsData);
  private readonly access = inject(EventAccess);
  private readonly club = inject(ClubService);
  private readonly auth = inject(AuthService);

  protected readonly myId = computed(() => this.auth.user()?.id ?? null);
  protected readonly upcoming = signal<EventView[] | null>(null);
  protected readonly past = signal<EventView[] | null>(null);
  protected readonly morePast = signal(false);
  protected readonly loadingPast = signal(false);
  protected readonly error = signal(false);
  protected readonly scope = signal<CreateScope | null>(null);
  protected readonly canCreate = computed(() => {
    const s = this.scope();
    return !!s && (s.admin || !!s.organizerFrom);
  });

  constructor() {
    void this.load();
    this.access.createScope().then(
      (s) => this.scope.set(s),
      (e) => console.error(e),
    );
  }

  async load(): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId) return;
    this.error.set(false);
    try {
      this.upcoming.set(await this.data.upcoming(clubId));
    } catch (e) {
      console.error(e);
      this.error.set(true);
    }
  }

  protected onTab(index: number): void {
    if (index === 1 && !this.past()) void this.loadPast(false);
  }

  async loadPast(more: boolean): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId) return;
    this.loadingPast.set(true);
    try {
      const current = more ? (this.past() ?? []) : [];
      const page = await this.data.past(clubId, current.at(-1)?.starts_at);
      this.past.set([...current, ...page]);
      this.morePast.set(page.length === 20);
    } catch (e) {
      console.error(e);
      this.past.set(this.past() ?? []);
    } finally {
      this.loadingPast.set(false);
    }
  }
}
