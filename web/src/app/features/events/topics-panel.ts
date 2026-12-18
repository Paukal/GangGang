import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { displayName } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { confirmAction } from '../../shared/ui/confirm-dialog';
import { EventsData } from './events.data';
import type { Topic } from './events.model';

/** Monthly Table: suggest topics, vote, and (host/admin) pick the ones to discuss. */
@Component({
  selector: 'app-topics-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatCardModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
  ],
  template: `
    <mat-card appearance="outlined">
      <mat-card-header>
        <mat-icon matCardAvatar aria-hidden="true">forum</mat-icon>
        <mat-card-title>Discussion topics</mat-card-title>
        <mat-card-subtitle>
          @if (open()) {
            Suggest topics and vote for the ones you'd like to discuss.
          } @else {
            Voting is closed.
          }
        </mat-card-subtitle>
      </mat-card-header>
      <mat-card-content>
        @if (selected().length) {
          <h3 class="sub">Selected</h3>
          <ol class="selected">
            @for (t of selected(); track t.id) {
              <li>
                <strong>{{ t.title }}</strong>
                @if (t.details) {
                  <span class="muted">{{ t.details }}</span>
                }
              </li>
            }
          </ol>
        }

        @if (ranked().length) {
          <h3 class="sub">{{ open() ? 'Suggestions' : 'All suggestions' }}</h3>
          <ul class="topics">
            @for (t of ranked(); track t.id) {
              @let voted = hasVoted(t);
              <li [class.picked]="t.selected">
                <button
                  type="button"
                  class="vote"
                  [class.on]="voted"
                  [disabled]="!open() || busy()"
                  (click)="vote(t, !voted)"
                  [attr.aria-pressed]="voted"
                  [attr.aria-label]="(voted ? 'Remove vote for ' : 'Vote for ') + t.title"
                >
                  <mat-icon>{{ voted ? 'thumb_up' : 'thumb_up_off_alt' }}</mat-icon>
                  <span>{{ t.votes.length }}</span>
                </button>
                <span class="text">
                  <strong>{{ t.title }}</strong>
                  @if (t.details) {
                    <span class="muted">{{ t.details }}</span>
                  }
                  <span class="muted small">
                    by {{ t.proposer ? name(t.proposer) : 'a former member' }}
                  </span>
                </span>
                @if (canManage()) {
                  <button
                    mat-icon-button
                    type="button"
                    (click)="select(t, !t.selected)"
                    [attr.aria-label]="(t.selected ? 'Unselect ' : 'Select ') + t.title"
                  >
                    <mat-icon>{{ t.selected ? 'check_box' : 'check_box_outline_blank' }}</mat-icon>
                  </button>
                }
                @if (canManage() || (t.proposed_by === myId() && !t.selected && open())) {
                  <button
                    mat-icon-button
                    type="button"
                    (click)="remove(t)"
                    [attr.aria-label]="'Delete ' + t.title"
                  >
                    <mat-icon>delete</mat-icon>
                  </button>
                }
              </li>
            }
          </ul>
        } @else {
          <p class="muted">No topics yet. Be the first to suggest one.</p>
        }

        @if (open()) {
          <form [formGroup]="form" (ngSubmit)="propose()" class="propose">
            <mat-form-field subscriptSizing="dynamic">
              <mat-label>Suggest a topic</mat-label>
              <input matInput formControlName="title" maxlength="120" />
            </mat-form-field>
            <mat-form-field subscriptSizing="dynamic">
              <mat-label>A few words (optional)</mat-label>
              <input matInput formControlName="details" maxlength="1000" />
            </mat-form-field>
            <button mat-stroked-button type="submit" [disabled]="busy() || form.invalid">
              <mat-icon>add</mat-icon>
              Suggest
            </button>
          </form>
        }
      </mat-card-content>
    </mat-card>
  `,
  styles: `
    .sub {
      font: var(--mat-sys-title-small);
      margin: 12px 0 4px;
    }
    .selected {
      margin: 0;
      padding-inline-start: 20px;
      display: grid;
      gap: 6px;
    }
    .selected li span,
    .text span {
      display: block;
    }
    .topics {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 4px;
    }
    .topics li {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 0;
      border-block-end: 1px solid var(--mat-sys-outline-variant);
    }
    .topics li.picked strong {
      color: var(--mat-sys-primary);
    }
    .text {
      flex: 1;
      min-inline-size: 0;
    }
    .small {
      font: var(--mat-sys-body-small);
    }
    .vote {
      display: grid;
      justify-items: center;
      min-inline-size: 44px;
      padding: 4px;
      border: none;
      border-radius: 12px;
      background: transparent;
      color: var(--mat-sys-on-surface-variant);
      font: var(--mat-sys-label-medium);
      cursor: pointer;
    }
    .vote.on {
      background: var(--mat-sys-secondary-container);
      color: var(--mat-sys-on-secondary-container);
    }
    .vote:disabled {
      cursor: default;
    }
    .propose {
      display: grid;
      gap: 8px;
      margin-block-start: 16px;
    }
  `,
})
export class TopicsPanel {
  private readonly data = inject(EventsData);
  private readonly notify = inject(NotifyService);
  private readonly dialog = inject(MatDialog);

  readonly eventId = input.required<string>();
  readonly topics = input.required<Topic[]>();
  readonly open = input(false);
  readonly canManage = input(false);
  readonly myId = input<string | null>(null);
  /** Ask the parent to refetch after a change (realtime also catches it). */
  readonly changed = output<void>();

  protected readonly busy = signal(false);
  protected readonly name = displayName;
  protected readonly ranked = computed(() =>
    [...this.topics()].sort(
      (a, b) => b.votes.length - a.votes.length || a.created_at.localeCompare(b.created_at),
    ),
  );
  protected readonly selected = computed(() => this.ranked().filter((t) => t.selected));

  protected readonly form = inject(NonNullableFormBuilder).group({
    title: ['', [Validators.required, Validators.maxLength(120)]],
    details: ['', Validators.maxLength(1000)],
  });

  protected hasVoted(t: Topic): boolean {
    return t.votes.some((v) => v.user_id === this.myId());
  }

  async propose(): Promise<void> {
    const { title, details } = this.form.getRawValue();
    await this.run(async () => {
      await this.data.proposeTopic(this.eventId(), title.trim(), details.trim());
      this.form.reset();
    });
  }

  async vote(t: Topic, vote: boolean): Promise<void> {
    await this.run(() => this.data.vote(t.id, vote));
  }

  async select(t: Topic, selected: boolean): Promise<void> {
    await this.run(() => this.data.select(t.id, selected));
  }

  async remove(t: Topic): Promise<void> {
    const ok = await confirmAction(this.dialog, {
      title: 'Delete topic?',
      message: `"${t.title}" and its votes will be removed.`,
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (ok) await this.run(() => this.data.deleteTopic(t.id));
  }

  private async run(fn: () => Promise<void>): Promise<void> {
    this.busy.set(true);
    try {
      await fn();
      this.changed.emit();
    } catch (e) {
      this.notify.error(e);
    } finally {
      this.busy.set(false);
    }
  }
}
