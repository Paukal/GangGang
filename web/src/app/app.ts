import { ScrollMemory } from './core/scroll-memory';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatIconRegistry } from '@angular/material/icon';
import { RouterOutlet } from '@angular/router';
import { AppUpdateService } from './core/app-update.service';
import { ThemeService } from './core/theme.service';
import { purgeLegacyDrafts } from './features/chat/chat-storage';

@Component({
  selector: 'app-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterOutlet],
  template: '<router-outlet />',
})
export class App {
  // Instantiate early so the stored theme applies before the first paint of routes.
  private readonly theme = inject(ThemeService);

  constructor() {
    purgeLegacyDrafts();
    inject(MatIconRegistry).setDefaultFontSetClass('material-symbols-outlined');
    inject(AppUpdateService).start();
    inject(ScrollMemory).start();
  }
}
