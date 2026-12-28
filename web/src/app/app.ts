import { ScrollMemory } from './core/scroll-memory';
import { ChangeDetectionStrategy, Component, effect, inject } from '@angular/core';
import { OverlayContainer } from '@angular/cdk/overlay';
import { MatIconRegistry } from '@angular/material/icon';
import { RouterOutlet } from '@angular/router';
import { AppUpdateService } from './core/app-update.service';
import { AuthService } from './core/auth.service';
import { ThemeService } from './core/theme.service';
import { purgeLegacyDrafts } from './features/chat/chat-storage';

@Component({
  selector: 'app-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterOutlet],
  template: '@if (!reloadRequired()) { <router-outlet /> }',
})
export class App {
  // Instantiate early so the stored theme applies before the first paint of routes.
  private readonly theme = inject(ThemeService);
  private readonly auth = inject(AuthService);
  protected readonly reloadRequired = this.auth.reloadRequired;

  constructor() {
    purgeLegacyDrafts();
    inject(MatIconRegistry).setDefaultFontSetClass('material-symbols-outlined');
    inject(AppUpdateService).start();
    inject(ScrollMemory).start();

    const overlay = inject(OverlayContainer);
    effect(() => {
      if (!this.reloadRequired()) return;
      // Hide the old UI during the reload, including any overlay still animating out.
      overlay.getContainerElement().style.display = 'none';
      document.location.reload();
    });
  }
}
