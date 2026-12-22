import {
  type ApplicationConfig,
  isDevMode,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import {
  PreloadAllModules,
  provideRouter,
  withComponentInputBinding,
  withInMemoryScrolling,
  withPreloading,
  withViewTransitions,
} from '@angular/router';
import { provideServiceWorker } from '@angular/service-worker';
import { MAT_FORM_FIELD_DEFAULT_OPTIONS } from '@angular/material/form-field';
import { routes } from './app.routes';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(
      routes,
      withComponentInputBinding(),
      // ScrollMemory restores positions on back/forward (after the page's data loads).
      withInMemoryScrolling({ scrollPositionRestoration: 'disabled' }),
      // Quick cross-fade between pages (skipped where unsupported or with reduced motion).
      withViewTransitions({ skipInitialTransition: true }),
      // Download the other tabs' code in the background once the app is up, so the first tap
      // on Chat, Events… doesn't wait for it.
      withPreloading(PreloadAllModules),
    ),
    // sw.js wraps Angular's ngsw-worker.js and adds the app-icon badge.
    provideServiceWorker('sw.js', {
      enabled: !isDevMode(),
      registrationStrategy: 'registerWhenStable:30000',
    }),
    { provide: MAT_FORM_FIELD_DEFAULT_OPTIONS, useValue: { appearance: 'outline' } },
  ],
};
