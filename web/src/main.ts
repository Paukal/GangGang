import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
// Catches the browser's install offer as early as possible (Home's Install button).
import './app/core/install.service';
import { App } from './app/app';

bootstrapApplication(App, appConfig)
  .catch((err) => console.error(err))
  .finally(hideSplash);

/** Fade out the launch splash (index.html) once the app is up, after a short burn. */
function hideSplash(): void {
  const splash = document.getElementById('splash');
  if (!splash) return;
  // Time it from when the splash started burning (not from navigation start). In a browser
  // tab the splash is hidden and has no animation, so it goes straight away.
  const burning = splash.querySelector('.splash-glow')?.getAnimations?.()[0]?.currentTime;
  const elapsed = typeof burning === 'number' ? burning : Infinity;
  const wait = Math.max(0, 1200 - elapsed);
  setTimeout(() => {
    splash.classList.add('done');
    setTimeout(() => splash.remove(), 400);
  }, wait);
}
