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
import { formatDateRange, formatWeekRange } from '../../shared/time/club-time';
import { Avatar } from '../../shared/ui/avatar';
import { confirmAction } from '../../shared/ui/confirm-dialog';
import { PageState } from '../../shared/ui/page-state';
import { AvailabilityData } from '../availability/availability.data';
import type { Week } from '../availability/availability.model';
import { MembersData, type MemberRow } from '../members/members.data';
import {
  RotationData,
  isWeekTurn,
  turnText,
  type Assignment,
  type PreviewEntry,
  type RotationEntry,
  type TurnSettings,
  type TurnUnit,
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
  protected readonly settings = signal<TurnSettings | null>(null);
  /** Admin's turn length form. */
  protected readonly unitInput = signal<TurnUnit>('week');
  protected readonly lengthInput = signal(1);
  protected readonly lengthChoices = computed(() =>
    Array.from({ length: this.unitInput() === 'day' ? 6 : 24 }, (_, i) => i + 1),
  );
  protected readonly settingsChanged = computed(() => {
    const s = this.settings();
    return !!s && (s.turn_unit !== this.unitInput() || s.turn_length !== this.lengthInput());
  });
  /** "Each week…", "Each turn lasts 3 days…". */
  protected readonly intro = computed(() => {
    const s = this.settings();
    if (!s || (s.turn_unit === 'week' && s.turn_length === 1))
      return 'Each week one member organizes the meet. Turns rotate automatically.';
    const n = s.turn_length;
    const len = s.turn_unit === 'day' ? `${n} day${n > 1 ? 's' : ''}` : `${n} weeks`;
    return s.turn_unit === 'day'
      ? `Each turn lasts ${len}. A meet is optional: +10 for organizing one, and events count +5.`
      : `Each turn lasts ${len}, with one meet per turn. Turns rotate automatically.`;
  });
  /** "This week" for a plain week turn, else "Now". */
  protected readonly currentTitle = computed(() => {
    const a = this.current();
    return !a || isWeekTurn(a) ? 'This week' : 'Now';
  });
  /** "this week" or "this turn", for button and dialog texts. */
  protected readonly turnWord = computed(() => {
    const a = this.current();
    return a && !isWeekTurn(a) ? 'this turn' : 'this week';
  });

  protected readonly myId = computed(() => this.auth.user()?.id ?? null);
  protected readonly iAmOrganizer = computed(() => this.current()?.user_id === this.myId());
  protected readonly iAmActive = computed(() => this.club.membership()?.status === 'active');
  protected readonly activeMembers = computed(() =>
    this.members().filter((m) => m.status === 'active'),
  );
  protected readonly pastHistory = computed(() =>
    this.history().filter((a) => a.id !== this.current()?.id),
  );
  protected readonly name = displayName;
  protected readonly range = formatWeekRange;
  protected readonly turnRange = (a: { starts_on: string; ends_on: string }) =>
    formatDateRange(a.starts_on, a.ends_on);
  protected readonly previewRange = (p: PreviewEntry) => formatDateRange(p.week_start, p.ends_on);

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
    if (a.kept_turn) return 'kept their turn';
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
      const [current, preview, history, rotation, members, settings] = await Promise.all([
        this.data.currentTurn(clubId),
        this.data.preview(clubId, 4),
        this.data.history(clubId, 20),
        this.data.rotation(clubId),
        this.membersData.list(clubId, ['active', 'paused', 'former']),
        this.data.turnSettings(clubId),
      ]);
      this.settings.set(settings);
      this.unitInput.set(settings.turn_unit);
      this.lengthInput.set(settings.turn_length);
      this.week.set(week);
      this.current.set(current);
      this.preview.set(preview);
      this.history.set(history);
      this.rotation.set(rotation);
      this.members.set(members);
      this.orderChanged.set(false);
      this.volunteer.set(
        current ? await this.data.volunteerState(current.id).catch(() => null) : null,
      );
    } catch (e) {
      console.error(e);
      this.loadError.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  async requestReplacement(): Promise<void> {
    const turn = this.current();
    if (!turn) return;
    const ok = await confirmAction(this.dialog, {
      title: `Can't organize ${this.turnWord()}?`,
      message:
        turn.unit === 'day'
          ? "The next person in the rotation is asked to take over, and you'll take their next turn."
          : "The next person in the rotation is asked to take over, and you'll take their next turn. If nobody can, there's no penalty and you keep your turn.",
      confirmLabel: "Can't organize",
    });
    if (!ok) return;
    await this.run(
      () => this.data.requestReplacement(turn.id, this.replacementNote()),
      'The next person has been asked',
    );
    this.replacementNote.set('');
  }

  async takeOver(): Promise<void> {
    const turn = this.current();
    if (!turn) return;
    await this.run(() => this.data.takeOver(turn.id), "You're now the organizer. Thank you!");
  }

  async volunteerToOrganize(): Promise<void> {
    const org = this.current();
    if (!org) return;
    const reward =
      org.unit === 'day'
        ? 'you organize instead: +10 if at least 2 others come to a meet'
        : `you organize ${turnText(org)}'s meet: +20 when at least 2 others come`;
    const ok = await confirmAction(this.dialog, {
      title: 'Volunteer to organize?',
      message: `${this.name(org.profile)} gets your offer in a private chat and can say yes or no. If they say yes, ${reward}.`,
      confirmLabel: 'Send offer',
    });
    if (!ok) return;
    await this.run(
      () => this.data.volunteer(org.id),
      "Offer sent. You'll get a notification with the answer.",
    );
  }

  async override(): Promise<void> {
    const target = this.current()?.id ?? this.week()?.id;
    const userId = this.overrideTo();
    if (!target || !userId) return;
    await this.run(() => this.data.override(target, userId), 'Organizer changed');
    this.overrideTo.set(null);
  }

  async saveTurnLength(): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId) return;
    await this.run(
      () => this.data.setTurnLength(clubId, this.unitInput(), this.lengthInput()),
      'Saved. It applies from the next turn.',
    );
  }

  protected setUnit(unit: TurnUnit): void {
    this.unitInput.set(unit);
    if (this.lengthInput() > this.lengthChoices().length) this.lengthInput.set(1);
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
