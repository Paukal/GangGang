import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { debounceTime } from 'rxjs';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule } from '@angular/material/dialog';
import { AuthService } from '../../core/auth.service';
import { ClubService } from '../../core/club.service';
import { PageState } from '../../shared/ui/page-state';
import type { MemberRow } from '../members/members.data';
import { PollCard } from './poll-card';
import { PollsData, type Poll } from './polls.data';

export interface PollViewData {
  pollId: string;
  members: Map<string, MemberRow>;
}

/** One poll in a dialog (from a poll message in the chat history), live. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule, MatDialogModule, PageState, PollCard],
  template: `
    <mat-dialog-content>
      @if (poll(); as p) {
        <app-poll-card [poll]="p" [members]="data.members" [myId]="myId()" (changed)="load()" />
      } @else if (missing()) {
        <app-page-state kind="empty" icon="ballot" title="This poll was deleted" />
      } @else {
        <app-page-state kind="loading" />
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" mat-dialog-close>Close</button>
    </mat-dialog-actions>
  `,
})
export class PollViewDialog {
  protected readonly data = inject<PollViewData>(MAT_DIALOG_DATA);
  private readonly polls = inject(PollsData);
  private readonly club = inject(ClubService);
  private readonly auth = inject(AuthService);

  protected readonly poll = signal<Poll | null>(null);
  protected readonly missing = signal(false);
  protected readonly myId = computed(() => this.auth.user()?.id ?? null);

  constructor() {
    const clubId = this.club.clubId();
    if (clubId) {
      const sub = this.polls
        .changes(clubId, `view:${this.data.pollId}`)
        .pipe(debounceTime(250))
        .subscribe(() => void this.load());
      inject(DestroyRef).onDestroy(() => sub.unsubscribe());
    }
    void this.load();
  }

  async load(): Promise<void> {
    try {
      const p = await this.polls.get(this.data.pollId);
      this.poll.set(p);
      this.missing.set(!p);
    } catch (e) {
      console.error(e);
    }
  }
}

export function openPollView(dialog: MatDialog, data: PollViewData): void {
  dialog.open(PollViewDialog, { data, width: '440px', maxWidth: '95vw' });
}
