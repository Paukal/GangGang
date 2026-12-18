import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { ClubService, displayName, shortName } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { formatClubInstant } from '../../shared/time/club-time';
import { Avatar } from '../../shared/ui/avatar';
import { confirmAction } from '../../shared/ui/confirm-dialog';
import type { MemberRow } from '../members/members.data';
import { PollsData, isPollOpen, type Poll } from './polls.data';

interface OptionView {
  id: string;
  label: string;
  count: number;
  percent: number;
  mine: boolean;
  top: boolean;
  voters: MemberRow[];
}

/**
 * One poll: options with vote bars and voters, tap to vote (several choices), add an
 * option, and resolve/delete for the creator or an admin. Emits `changed` after writes
 * (realtime also refreshes the parent).
 */
@Component({
  selector: 'app-poll-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, MatButtonModule, MatIconModule, MatMenuModule, Avatar],
  template: `
    @let p = poll();
    <div class="poll" [class.closed]="!open()">
      <div class="head">
        <mat-icon class="kind" aria-hidden="true">ballot</mat-icon>
        <div class="q">
          <strong>{{ p.question }}</strong>
          <span class="muted small">{{ meta() }}</span>
        </div>
        @if (canManage()) {
          <button
            mat-icon-button
            type="button"
            class="more"
            [matMenuTriggerFor]="menu"
            aria-label="Poll actions"
          >
            <mat-icon>more_vert</mat-icon>
          </button>
          <mat-menu #menu="matMenu">
            <button mat-menu-item type="button" (click)="remove()">
              <mat-icon>delete</mat-icon>
              Delete poll
            </button>
          </mat-menu>
        }
      </div>

      <ul class="options" [attr.aria-label]="'Options for ' + p.question">
        @for (o of options(); track o.id) {
          <li>
            <button
              type="button"
              class="option"
              [class.mine]="o.mine"
              [class.top]="o.top && !open()"
              [disabled]="!open() || busy()"
              [attr.aria-pressed]="o.mine"
              (click)="toggle(o.id, !o.mine)"
            >
              <span class="fill" [style.inline-size.%]="o.percent"></span>
              <mat-icon class="check" aria-hidden="true">
                {{ o.mine ? 'check_box' : 'check_box_outline_blank' }}
              </mat-icon>
              <span class="label">{{ o.label }}</span>
              <span class="voters" aria-hidden="true">
                @for (v of o.voters.slice(0, 4); track v.user_id) {
                  <app-avatar
                    [path]="v.profile.avatar_path"
                    [url]="v.profile.avatar_url"
                    [name]="name(v)"
                    [size]="20"
                  />
                }
              </span>
              <span class="count">{{ o.count }}</span>
            </button>
            @if (o.voters.length) {
              <span class="who muted">{{ voterNames(o) }}</span>
            }
          </li>
        }
      </ul>

      @if (open()) {
        <form class="add" (ngSubmit)="addOption()">
          <input
            name="newOption"
            [(ngModel)]="newOption"
            maxlength="100"
            placeholder="Add an option"
            aria-label="Add an option"
          />
          <button
            mat-icon-button
            type="submit"
            [disabled]="!newOption.trim() || busy()"
            aria-label="Add option"
          >
            <mat-icon>add</mat-icon>
          </button>
        </form>
        @if (canManage()) {
          <div class="actions">
            <button mat-stroked-button type="button" (click)="resolve()" [disabled]="busy()">
              <mat-icon>task_alt</mat-icon>
              Resolved
            </button>
          </div>
        }
      }
    </div>
  `,
  styles: `
    .poll {
      display: grid;
      gap: 10px;
    }
    .head {
      display: flex;
      align-items: flex-start;
      gap: 10px;
    }
    .kind {
      color: var(--mat-sys-primary);
      flex: none;
      margin-block-start: 2px;
    }
    .q {
      flex: 1;
      min-inline-size: 0;
      display: grid;
      gap: 2px;
      overflow-wrap: anywhere;
    }
    .small {
      font: var(--mat-sys-body-small);
    }
    .more {
      margin: -8px -8px 0 0;
    }
    .options {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 8px;
    }
    .option {
      position: relative;
      overflow: hidden;
      display: flex;
      align-items: center;
      gap: 8px;
      inline-size: 100%;
      min-block-size: 40px;
      padding: 6px 12px 6px 8px;
      border: 1px solid var(--mat-sys-outline-variant);
      border-radius: 10px;
      background: var(--mat-sys-surface);
      color: var(--mat-sys-on-surface);
      font: var(--mat-sys-body-medium);
      text-align: start;
      cursor: pointer;
    }
    .option:disabled {
      cursor: default;
      color: var(--mat-sys-on-surface);
    }
    .option:focus-visible {
      outline: 2px solid var(--mat-sys-primary);
    }
    .option.mine {
      border-color: var(--mat-sys-primary);
    }
    .option.top {
      border-color: var(--mat-sys-primary);
      font-weight: 500;
    }
    .fill {
      position: absolute;
      inset-block: 0;
      inset-inline-start: 0;
      background: color-mix(in srgb, var(--mat-sys-primary) 16%, transparent);
      transition: inline-size 200ms ease;
    }
    .check,
    .label,
    .voters,
    .count {
      position: relative;
    }
    .check {
      flex: none;
      color: var(--mat-sys-primary);
    }
    .label {
      flex: 1;
      min-inline-size: 0;
      overflow-wrap: anywhere;
    }
    .voters {
      display: flex;
      flex: none;
    }
    .voters app-avatar + app-avatar {
      margin-inline-start: -6px;
    }
    .count {
      flex: none;
      min-inline-size: 16px;
      text-align: end;
      font: var(--mat-sys-label-large);
    }
    .who {
      display: block;
      padding: 2px 4px 0;
      font: var(--mat-sys-body-small);
    }
    .add {
      display: flex;
      align-items: center;
      gap: 4px;
    }
    .add input {
      flex: 1;
      min-inline-size: 0;
      padding: 8px 12px;
      border: 1px solid var(--mat-sys-outline-variant);
      border-radius: 10px;
      background: transparent;
      color: var(--mat-sys-on-surface);
      font: var(--mat-sys-body-medium);
    }
    .add input:focus {
      outline: 2px solid var(--mat-sys-primary);
      outline-offset: -1px;
    }
    .actions {
      display: flex;
      justify-content: flex-end;
    }
  `,
})
export class PollCard {
  private readonly data = inject(PollsData);
  private readonly club = inject(ClubService);
  private readonly notify = inject(NotifyService);
  private readonly dialog = inject(MatDialog);

  readonly poll = input.required<Poll>();
  readonly members = input<Map<string, MemberRow>>(new Map());
  readonly myId = input<string | null>(null);
  /** Re-evaluated by the parent so deadlines close the poll without a reload. */
  readonly now = input<number>(Date.now());
  readonly changed = output<void>();

  protected readonly busy = signal(false);
  protected newOption = '';
  protected readonly name = (m: MemberRow) => displayName(m.profile);

  protected readonly open = computed(() => isPollOpen(this.poll(), this.now()));
  protected readonly canManage = computed(
    () => this.club.isAdmin() || (!!this.myId() && this.poll().created_by === this.myId()),
  );
  protected readonly voterCount = computed(
    () => new Set(this.poll().votes.map((v) => v.user_id)).size,
  );
  protected readonly options = computed<OptionView[]>(() => {
    const p = this.poll();
    const me = this.myId();
    const voters = this.voterCount();
    const counts = p.options.map((o) => p.votes.filter((v) => v.option_id === o.id).length);
    const max = Math.max(0, ...counts);
    return p.options.map((o, i) => {
      const votes = p.votes.filter((v) => v.option_id === o.id);
      return {
        id: o.id,
        label: o.label,
        count: counts[i],
        percent: voters ? Math.round((counts[i] / voters) * 100) : 0,
        mine: !!me && votes.some((v) => v.user_id === me),
        top: max > 0 && counts[i] === max,
        voters: votes.map((v) => this.members().get(v.user_id)).filter((m): m is MemberRow => !!m),
      };
    });
  });
  protected readonly meta = computed(() => {
    const p = this.poll();
    const creator = p.created_by ? this.members().get(p.created_by) : undefined;
    const parts = [creator ? `by ${displayName(creator.profile)}` : null];
    const n = this.voterCount();
    parts.push(`${n} ${n === 1 ? 'person' : 'people'} voted`);
    if (p.resolved_at) parts.push(p.resolved_by ? 'Resolved' : 'Closed at the deadline');
    else if (p.closes_at && !this.open()) parts.push('Closed');
    else if (p.closes_at)
      parts.push(
        `closes ${formatClubInstant(p.closes_at, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`,
      );
    return parts.filter(Boolean).join(' · ');
  });

  protected voterNames(o: OptionView): string {
    return o.voters.map((v) => shortName(v.profile)).join(', ');
  }

  protected async toggle(optionId: string, vote: boolean): Promise<void> {
    await this.run(() => this.data.vote(optionId, vote), 'Could not save your vote.');
  }

  protected async addOption(): Promise<void> {
    const label = this.newOption.trim();
    if (!label) return;
    const ok = await this.run(() => this.data.addOption(this.poll().id, label), 'Could not add.');
    if (ok) this.newOption = '';
  }

  protected async resolve(): Promise<void> {
    const ok = await confirmAction(this.dialog, {
      title: 'Mark this poll as resolved?',
      message: 'Voting stops and the result is posted.',
      confirmLabel: 'Resolved',
    });
    if (ok) await this.run(() => this.data.resolve(this.poll().id), 'Could not resolve the poll.');
  }

  protected async remove(): Promise<void> {
    const ok = await confirmAction(this.dialog, {
      title: 'Delete this poll?',
      message: 'The poll and all its votes will be removed.',
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (ok) await this.run(() => this.data.remove(this.poll().id), 'Could not delete the poll.');
  }

  private async run(fn: () => Promise<void>, fallback: string): Promise<boolean> {
    this.busy.set(true);
    try {
      await fn();
      this.changed.emit();
      return true;
    } catch (e) {
      this.notify.error(e, fallback);
      return false;
    } finally {
      this.busy.set(false);
    }
  }
}
