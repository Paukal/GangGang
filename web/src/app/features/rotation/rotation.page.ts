import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import {
  CdkDrag,
  CdkDragDrop,
  CdkDragHandle,
  CdkDropList,
  moveItemInArray,
} from '@angular/cdk/drag-drop';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatListModule } from '@angular/material/list';
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { AuthService } from '../../core/auth.service';
import { ClubService, displayName } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { formatWeekRange } from '../../shared/time/club-time';
import { Avatar } from '../../shared/ui/avatar';
import { confirmAction } from '../../shared/ui/confirm-dialog';
import { PageState } from '../../shared/ui/page-state';
import { AvailabilityData } from '../availability/availability.data';
import type { Week } from '../availability/availability.model';
import { MembersData, type MemberRow } from '../members/members.data';
import {
  RotationData,
  type Assignment,
  type PreviewEntry,
  type RotationEntry,
  type VolunteerState,
} from './rotation.data';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    RouterLink,
    CdkDropList,
    CdkDrag,
    CdkDragHandle,
    MatButtonModule,
    MatCardModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatListModule,
    MatSelectModule,
    MatSlideToggleModule,
    Avatar,
    PageState,
  ],
  templateUrl: './rotation.page.html',
  styleUrl: './rotation.page.scss',
})
export class RotationPage {
  private readonly data = inject(RotationData);
  private readonly weeks = inject(AvailabilityData);
  private readonly membersData = inject(MembersData);
  protected readonly club = inject(ClubService);
  private readonly auth = inject(AuthService);
  private readonly notify = inject(NotifyService);
  private readonly dialog = inject(MatDialog);

  protected readonly loading = signal(true);
  protected readonly loadError = signal(false);
  protected readonly busy = signal(false);
  protected readonly week = signal<Week | null>(null);
  protected readonly current = signal<Assignment | null>(null);
  protected readonly volunteer = signal<VolunteerState | null>(null);
  protected readonly preview = signal<PreviewEntry[]>([]);
  protected readonly history = signal<Assignment[]>([]);
  protected readonly rotation = signal<RotationEntry[]>([]);
  protected readonly members = signal<MemberRow[]>([]);

  protected readonly overrideTo = signal<string | null>(null);
  protected readonly replacementNote = signal('');
  protected readonly orderChanged = signal(false);

  protected readonly myId = computed(() => this.auth.user()?.id ?? null);
  protected readonly iAmOrganizer = computed(() => this.current()?.user_id === this.myId());
  protected readonly iAmActive = computed(() => this.club.membership()?.status === 'active');
  protected readonly activeMembers = computed(() =>
    this.members().filter((m) => m.status === 'active'),
  );
  protected readonly pastHistory = computed(() =>
    this.history().filter((a) => a.week_id !== this.week()?.id),
  );

  protected readonly name = displayName;
  protected readonly range = formatWeekRange;

  constructor() {
    void this.load();
  }

  protected memberName(userId: string): string {
    const m = this.members().find((x) => x.user_id === userId);
    return m ? displayName(m.profile) : 'Former member';
  }

  protected memberAvatar(userId: string): string | null {
    const p = this.members().find((x) => x.user_id === userId)?.profile;
    return p?.avatar_path ?? p?.avatar_url ?? null;
  }

  protected memberStatus(userId: string): string | undefined {
    return this.members().find((x) => x.user_id === userId)?.status;
  }

  protected sourceLabel(a: Assignment): string {
    if (a.source === 'override') return 'set by admin';
    if (a.kept_turn) return 'kept the turn from last week';
    if (a.source === 'swap') {
      if (a.note === 'Volunteered') return 'volunteered';
      return a.note === 'Swapped turns' ? 'swapped turns' : 'took over';
    }
    return '';
  }

  async load(): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId) return;
    this.loading.set(true);
    this.loadError.set(false);
    try {
      const week = await this.weeks.ensureCurrentWeek(clubId);
      const [current, preview, history, rotation, members] = await Promise.all([
        this.data.assignmentForWeek(week.id),
        this.data.preview(clubId, 4),
        this.data.history(clubId, 20),
        this.data.rotation(clubId),
        this.membersData.list(clubId, ['active', 'paused', 'former']),
      ]);
      this.week.set(week);
      this.current.set(current);
      this.preview.set(preview);
      this.history.set(history);
      this.rotation.set(rotation);
      this.members.set(members);
      this.orderChanged.set(false);
      this.volunteer.set(await this.data.volunteerState(week.id).catch(() => null));
    } catch (e) {
      console.error(e);
      this.loadError.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  async requestReplacement(): Promise<void> {
    const week = this.week();
    if (!week) return;
    const ok = await confirmAction(this.dialog, {
      title: "Can't organize this week?",
      message:
        "The next person in the rotation is asked to take over, and you'll take their next turn. If nobody can, there's no penalty and you keep your turn for next week.",
      confirmLabel: "Can't organize",
    });
    if (!ok) return;
    await this.run(
      () => this.data.requestReplacement(week.id, this.replacementNote()),
      'The next person has been asked',
    );
    this.replacementNote.set('');
  }

  async takeOver(): Promise<void> {
    const week = this.week();
    if (!week) return;
    await this.run(
      () => this.data.takeOver(week.id),
      "You're now this week's organizer. Thank you!",
    );
  }

  async volunteerToOrganize(): Promise<void> {
    const week = this.week();
    const org = this.current();
    if (!week || !org) return;
    const ok = await confirmAction(this.dialog, {
      title: 'Volunteer to organize?',
      message: `${this.name(org.profile)} gets your offer in a private chat and can say yes or no. If they say yes, you organize this week's meet: +20 when at least 2 others come.`,
      confirmLabel: 'Send offer',
    });
    if (!ok) return;
    await this.run(
      () => this.data.volunteer(week.id),
      "Offer sent. You'll get a notification with the answer.",
    );
  }

  async override(): Promise<void> {
    const week = this.week();
    const userId = this.overrideTo();
    if (!week || !userId) return;
    await this.run(() => this.data.override(week.id, userId), 'Organizer changed');
    this.overrideTo.set(null);
  }

  protected drop(event: CdkDragDrop<RotationEntry[]>): void {
    const list = [...this.rotation()];
    moveItemInArray(list, event.previousIndex, event.currentIndex);
    this.rotation.set(list);
    this.orderChanged.set(event.previousIndex !== event.currentIndex || this.orderChanged());
  }

  async saveOrder(): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId) return;
    await this.run(
      () =>
        this.data.setOrder(
          clubId,
          this.rotation().map((r) => r.user_id),
        ),
      'Rotation order saved',
    );
  }

  async setEligible(entry: RotationEntry, eligible: boolean): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId) return;
    await this.run(
      () => this.data.setEligible(clubId, entry.user_id, eligible),
      eligible ? 'Back in the rotation' : 'Skipped in the rotation',
    );
  }

  private async run(fn: () => Promise<void>, success: string): Promise<void> {
    this.busy.set(true);
    try {
      await fn();
      this.notify.success(success);
      await this.load();
    } catch (e) {
      this.notify.error(e);
    } finally {
      this.busy.set(false);
    }
  }
}
