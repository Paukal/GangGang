import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSliderModule } from '@angular/material/slider';
import { NotifyService } from '../../core/notify.service';
import { containsChatKey, isEncryptedText } from './encrypted-text';
import { ChatData, Gamble, GambleBet, GambleQuestion } from './chat.data';

export type GambleSetup = GambleQuestion & { correct: 1 | 2 };

export interface GambleSetupData {
  /** 'create': write the question; 'answer': the admin wrote it, just pick the right option. */
  mode: 'create' | 'answer' | 'convert';
  preset?: GambleQuestion;
}

/** Write a gamble question (or, for the admin's rule, pick the right answer). */
@Component({
  selector: 'app-gamble-setup',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, MatDialogModule, MatButtonModule, MatFormFieldModule, MatInputModule],
  template: `
    <h2 mat-dialog-title>🎲 Gamble surprise</h2>
    <mat-dialog-content>
      <p class="lead">
        GangGang reads the question and answers to score bets. Keep private details out of them.
      </p>
      @if (data.mode === 'answer') {
        <p class="lead">This photo is a gamble surprise. Pick the right answer to the question:</p>
        <p class="question">{{ question() }}</p>
      } @else {
        <p class="lead">
          Others bet 1-20 points on red or black before they see the photo. You get +1 for every
          wrong guess and −1 for every right one.
        </p>
        <mat-form-field appearance="outline" class="full">
          <mat-label>Question</mat-label>
          <input
            matInput
            maxlength="200"
            [ngModel]="question()"
            (ngModelChange)="question.set($event)"
            cdkFocusInitial
          />
        </mat-form-field>
        <div class="opts">
          <mat-form-field appearance="outline">
            <mat-label>🔴 Red</mat-label>
            <input
              matInput
              maxlength="40"
              [ngModel]="optionA()"
              (ngModelChange)="optionA.set($event)"
            />
          </mat-form-field>
          <mat-form-field appearance="outline">
            <mat-label>⚫ Black</mat-label>
            <input
              matInput
              maxlength="40"
              [ngModel]="optionB()"
              (ngModelChange)="optionB.set($event)"
            />
          </mat-form-field>
        </div>
        <p class="lead">Which one is right?</p>
        @if (containsSecret()) {
          <p role="alert">Keep recovery codes and keys out of the game.</p>
        }
      }
      <div class="pick" role="radiogroup" aria-label="The right answer">
        <button
          type="button"
          class="side red"
          role="radio"
          [attr.aria-checked]="correct() === 1"
          [class.on]="correct() === 1"
          (click)="correct.set(1)"
        >
          {{ optionA() || 'Red' }}
        </button>
        <button
          type="button"
          class="side black"
          role="radio"
          [attr.aria-checked]="correct() === 2"
          [class.on]="correct() === 2"
          (click)="correct.set(2)"
        >
          {{ optionB() || 'Black' }}
        </button>
      </div>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" mat-dialog-close>Cancel</button>
      <button mat-flat-button type="button" [disabled]="!valid()" (click)="done()">
        {{ data.mode === 'convert' ? 'Make it a gamble' : 'Send' }}
      </button>
    </mat-dialog-actions>
  `,
  styles: `
    .full {
      width: 100%;
    }
    .lead {
      margin: 0 0 12px;
      color: var(--mat-sys-on-surface-variant);
    }
    .question {
      margin: 0 0 16px;
      font: var(--mat-sys-title-medium);
    }
    .opts {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      gap: 8px;
    }
    .pick {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      gap: 8px;
    }
  `,
})
export class GambleSetupDialog {
  protected readonly data = inject<GambleSetupData>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<GambleSetupDialog, GambleSetup>);
  protected readonly question = signal(this.data.preset?.question ?? '');
  protected readonly optionA = signal(this.data.preset?.option_a ?? '');
  protected readonly optionB = signal(this.data.preset?.option_b ?? '');
  protected readonly correct = signal<1 | 2 | null>(null);

  protected readonly containsSecret = computed(() =>
    [this.question(), this.optionA(), this.optionB()].some(
      (value) => containsChatKey(value) || isEncryptedText(value),
    ),
  );
  protected readonly valid = computed(
    () =>
      !this.containsSecret() &&
      !!this.correct() &&
      !!this.question().trim() &&
      !!this.optionA().trim() &&
      !!this.optionB().trim(),
  );

  protected done(): void {
    if (!this.valid()) return;
    this.ref.close({
      question: this.question().trim(),
      option_a: this.optionA().trim(),
      option_b: this.optionB().trim(),
      correct: this.correct()!,
    });
  }
}

export interface GambleBetData {
  gamble: Gamble;
  user: string;
  active: () => boolean;
  /** My points (bets can't be more than this, or 20). */
  points: number;
}

/** Red or black: bet on the answer before the surprise opens. */
@Component({
  selector: 'app-gamble-bet',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, MatDialogModule, MatButtonModule, MatSliderModule],
  template: `
    <h2 mat-dialog-title>🎲 Place your bet</h2>
    <mat-dialog-content>
      <p class="question">{{ data.gamble.question }}</p>
      @if (result(); as r) {
        <p class="result" [class.won]="r.won" role="status">
          @if (r.won) {
            🎉 You won +{{ r.stake }} points!
          } @else {
            😬 Wrong, you lost {{ r.stake }} points.
          }
        </p>
      } @else if (max() < 1) {
        <p class="muted">You have no points to bet, so this one opens for free.</p>
      } @else {
        <div class="pick" role="radiogroup" aria-label="Your guess">
          <button
            type="button"
            class="side red"
            role="radio"
            [attr.aria-checked]="choice() === 1"
            [class.on]="choice() === 1"
            (click)="choice.set(1)"
          >
            {{ data.gamble.option_a }}
          </button>
          <button
            type="button"
            class="side black"
            role="radio"
            [attr.aria-checked]="choice() === 2"
            [class.on]="choice() === 2"
            (click)="choice.set(2)"
          >
            {{ data.gamble.option_b }}
          </button>
        </div>
        <label class="stake">
          <span>
            Bet
            <strong>{{ stake() }}</strong>
            point{{ stake() === 1 ? '' : 's' }}
            <span class="muted">· you have {{ data.points }}</span>
          </span>
          <mat-slider [min]="1" [max]="max()" [step]="1" [discrete]="true" [disabled]="max() === 1">
            <input matSliderThumb [ngModel]="stake()" (ngModelChange)="stake.set($event)" />
          </mat-slider>
        </label>
        <p class="muted small">Win: +{{ stake() }} · Lose: −{{ stake() }}</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      @if (result()) {
        <button mat-flat-button type="button" (click)="ref.close(result())">See the photo</button>
      } @else if (max() < 1) {
        <button mat-button type="button" mat-dialog-close>Cancel</button>
        <button mat-flat-button type="button" (click)="ref.close('free')">Open it</button>
      } @else {
        <button mat-button type="button" mat-dialog-close>Cancel</button>
        <button mat-flat-button type="button" [disabled]="!choice() || busy()" (click)="bet()">
          Bet {{ stake() }}
        </button>
      }
    </mat-dialog-actions>
  `,
  styles: `
    .question {
      margin: 0 0 16px;
      font: var(--mat-sys-title-medium);
    }
    .pick {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      gap: 8px;
      margin-bottom: 16px;
    }
    .stake {
      display: flex;
      flex-direction: column;
    }
    mat-slider {
      width: 100%;
      margin: 0;
    }
    .muted {
      color: var(--mat-sys-on-surface-variant);
    }
    .small {
      margin: 0;
      font: var(--mat-sys-body-small);
    }
    .result {
      margin: 0;
      font: var(--mat-sys-title-medium);
      color: var(--mat-sys-error);
    }
    .result.won {
      color: var(--mat-sys-primary);
    }
  `,
})
export class GambleBetDialog {
  protected readonly data = inject<GambleBetData>(MAT_DIALOG_DATA);
  protected readonly ref = inject(MatDialogRef<GambleBetDialog, GambleBet | 'free'>);
  private readonly chat = inject(ChatData);
  private readonly notify = inject(NotifyService);
  protected readonly max = computed(() => Math.min(20, Math.max(0, this.data.points)));
  protected readonly choice = signal<1 | 2 | null>(null);
  protected readonly stake = signal(Math.min(5, Math.max(1, Math.min(20, this.data.points))));
  protected readonly busy = signal(false);
  protected readonly result = signal<GambleBet | null>(null);

  protected async bet(): Promise<void> {
    const choice = this.choice();
    if (!choice || this.busy() || !this.data.active()) return;
    this.busy.set(true);
    try {
      this.result.set(
        await this.chat.placeBet(this.data.gamble.message_id, choice, this.stake(), this.data.user),
      );
    } catch (e) {
      this.notify.error(e, 'Could not place the bet.');
    } finally {
      this.busy.set(false);
    }
  }
}

export interface GambleBetsData {
  gamble: Gamble;
  nameOf: (userId: string) => string;
}

/** For whoever set the gamble: the right answer and everyone's bets. */
@Component({
  selector: 'app-gamble-bets',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatDialogModule, MatButtonModule],
  template: `
    <h2 mat-dialog-title>🎲 {{ data.gamble.question }}</h2>
    <mat-dialog-content>
      @if (answer(); as a) {
        <p class="muted">
          Right answer:
          <strong>{{ a === 1 ? data.gamble.option_a : data.gamble.option_b }}</strong>
        </p>
      }
      @if (bets(); as list) {
        @if (list.length) {
          <ul role="list">
            @for (b of list; track b.user_id) {
              <li>
                <span>{{ data.nameOf(b.user_id) }}</span>
                <span class="muted">
                  {{ b.choice === 1 ? data.gamble.option_a : data.gamble.option_b }} · {{ b.stake }}
                </span>
                <span [class.won]="b.won" class="res">{{ b.won ? 'won' : 'lost' }}</span>
              </li>
            }
          </ul>
        } @else {
          <p class="muted">No bets yet.</p>
        }
      } @else {
        <p class="muted">Loading…</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" mat-dialog-close>Close</button>
    </mat-dialog-actions>
  `,
  styles: `
    ul {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    li {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto auto;
      gap: 12px;
      padding-block: 6px;
    }
    .muted {
      color: var(--mat-sys-on-surface-variant);
    }
    .res {
      color: var(--mat-sys-error);
    }
    .res.won {
      color: var(--mat-sys-primary);
    }
  `,
})
export class GambleBetsDialog {
  protected readonly data = inject<GambleBetsData>(MAT_DIALOG_DATA);
  private readonly chat = inject(ChatData);
  protected readonly bets = signal<GambleBet[] | null>(null);
  protected readonly answer = signal<number | null>(null);

  constructor() {
    const id = this.data.gamble.message_id;
    void this.chat.allBets(id).then(
      (b) => this.bets.set(b),
      () => this.bets.set([]),
    );
    void this.chat.gambleAnswer(id).then(
      (a) => this.answer.set(a),
      () => undefined,
    );
  }
}
