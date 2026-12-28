import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import { ClubService } from '../../core/club.service';
import { TitlesData, type MemberTitle } from './titles.data';

/** A member's titles as small badges; tap one to see why they hold it. */
@Component({
  selector: 'app-member-titles',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (titles().length) {
      <div class="titles" role="list" aria-label="Titles">
        @for (t of titles(); track t.title) {
          <button
            type="button"
            role="listitem"
            class="title"
            [class.on]="open() === t.title"
            [attr.aria-expanded]="open() === t.title"
            (click)="open.set(open() === t.title ? null : t.title)"
          >
            {{ t.emoji }} {{ t.name }}
          </button>
        }
      </div>
      @for (t of titles(); track t.title) {
        @if (open() === t.title) {
          <p class="why" aria-live="polite">{{ t.emoji }} {{ t.detail }} in the last 30 days</p>
        }
      }
    }
  `,
  styles: `
    .titles {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 6px;
    }
    .title {
      padding: 3px 10px;
      border: 1px solid var(--mat-sys-outline-variant);
      border-radius: 999px;
      background: var(--mat-sys-surface-container-high);
      color: var(--mat-sys-on-surface);
      font: var(--mat-sys-label-medium);
      cursor: pointer;
    }
    .title.on {
      border-color: var(--mat-sys-primary);
      background: var(--mat-sys-primary-container);
      color: var(--mat-sys-on-primary-container);
    }
    .why {
      margin: 6px 0 0;
      font: var(--mat-sys-body-small);
      color: var(--mat-sys-on-surface-variant);
    }
  `,
})
export class MemberTitles {
  private readonly data = inject(TitlesData);
  private readonly club = inject(ClubService);
  readonly userId = input.required<string>();
  protected readonly titles = signal<MemberTitle[]>([]);
  protected readonly open = signal<string | null>(null);

  constructor() {
    effect(() => {
      const clubId = this.club.clubId();
      const userId = this.userId();
      this.open.set(null);
      if (!clubId) return;
      void this.data.forMember(clubId, userId).then(
        (t) => this.titles.set(t),
        (e) => console.warn('Could not load titles', e),
      );
    });
  }
}
