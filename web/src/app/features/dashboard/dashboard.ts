import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { ClubService } from '../../core/club.service';
import { formatWeekRange, isoWeekNumber, weekStart } from '../../shared/time/club-time';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, MatButtonModule, MatCardModule, MatIconModule],
  template: `
    <header class="page-header">
      <h1>Hi, {{ firstName() }}</h1>
      <p class="muted">Week {{ weekNumber }} · {{ weekRange }}</p>
    </header>

    @if (club.membership()?.status === 'paused') {
      <mat-card appearance="outlined" class="notice">
        <mat-card-content>
          <mat-icon aria-hidden="true">pause_circle</mat-icon>
          Your membership is paused. You won't be picked as organizer or get weekly reminders.
        </mat-card-content>
      </mat-card>
    }

    <section class="grid" aria-label="This week">
      <mat-card appearance="outlined">
        <mat-card-header>
          <mat-icon matCardAvatar aria-hidden="true">event_available</mat-icon>
          <mat-card-title>Your availability</mat-card-title>
          <mat-card-subtitle>Weekly availability opens Monday 00:00</mat-card-subtitle>
        </mat-card-header>
        <mat-card-content class="muted">
          Availability tracking arrives in the next update.
        </mat-card-content>
        <mat-card-actions>
          <a mat-button routerLink="/availability">Open</a>
        </mat-card-actions>
      </mat-card>

      <mat-card appearance="outlined">
        <mat-card-header>
          <mat-icon matCardAvatar aria-hidden="true">star</mat-icon>
          <mat-card-title>Organizer</mat-card-title>
          <mat-card-subtitle>This week</mat-card-subtitle>
        </mat-card-header>
        <mat-card-content class="muted">
          Organizer rotation arrives in the next update.
        </mat-card-content>
      </mat-card>

      <mat-card appearance="outlined">
        <mat-card-header>
          <mat-icon matCardAvatar aria-hidden="true">celebration</mat-icon>
          <mat-card-title>Upcoming events</mat-card-title>
        </mat-card-header>
        <mat-card-content class="muted">No events yet.</mat-card-content>
        <mat-card-actions>
          <a mat-button routerLink="/events">All events</a>
        </mat-card-actions>
      </mat-card>
    </section>

    <section aria-label="Quick actions" class="actions">
      <a mat-stroked-button routerLink="/members">
        <mat-icon>group</mat-icon>
        Members
      </a>
      @if (club.isAdmin()) {
        <a mat-stroked-button routerLink="/admin">
          <mat-icon>admin_panel_settings</mat-icon>
          Administration
        </a>
      }
    </section>
  `,
  styles: `
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
      gap: 16px;
    }
    .notice mat-card-content {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .notice {
      margin-block-end: 16px;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-block-start: 24px;
    }
    mat-icon[matCardAvatar] {
      display: grid;
      place-items: center;
      color: var(--mat-sys-primary);
    }
  `,
})
export class Dashboard {
  protected readonly club = inject(ClubService);
  protected readonly firstName = computed(() => this.club.profile()?.first_name || 'there');

  private readonly monday = weekStart();
  protected readonly weekNumber = isoWeekNumber(this.monday);
  protected readonly weekRange = formatWeekRange(this.monday);
}
