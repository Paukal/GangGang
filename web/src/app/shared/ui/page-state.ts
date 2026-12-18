import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';

/** Consistent loading / empty / error placeholder. */
@Component({
  selector: 'app-page-state',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule, MatIconModule, MatProgressSpinnerModule],
  template: `
    @switch (kind()) {
      @case ('loading') {
        <mat-spinner diameter="36" aria-label="Loading" />
      }
      @default {
        <mat-icon aria-hidden="true">
          {{ icon() ?? (kind() === 'error' ? 'error_outline' : 'inbox') }}
        </mat-icon>
        @if (title()) {
          <h2>{{ title() }}</h2>
        }
        <p><ng-content /></p>
        @if (kind() === 'error') {
          <button mat-stroked-button type="button" (click)="retry.emit()">Try again</button>
        }
      }
    }
  `,
  host: { '[attr.role]': "kind() === 'error' ? 'alert' : 'status'" },
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
      padding: 32px 16px;
      text-align: center;
      color: var(--mat-sys-on-surface-variant);
    }
    mat-icon {
      font-size: 40px;
      inline-size: 40px;
      block-size: 40px;
    }
    h2 {
      margin: 0;
      font: var(--mat-sys-title-medium);
      color: var(--mat-sys-on-surface);
    }
    p {
      margin: 0;
      max-inline-size: 40ch;
    }
  `,
})
export class PageState {
  readonly kind = input<'loading' | 'empty' | 'error'>('empty');
  readonly title = input<string>();
  readonly icon = input<string>();
  readonly retry = output<void>();
}
