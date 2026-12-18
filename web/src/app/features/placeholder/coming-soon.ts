import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { PageState } from '../../shared/ui/page-state';

/** Temporary page for features scheduled in later phases. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PageState],
  template: `
    <header class="page-header">
      <h1>{{ title() }}</h1>
    </header>
    <app-page-state [icon]="icon()" title="Coming soon">{{ description() }}</app-page-state>
  `,
})
export class ComingSoon {
  // Bound from route data.
  readonly title = input('');
  readonly icon = input('construction');
  readonly description = input('');
}
