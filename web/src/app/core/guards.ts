import { inject } from '@angular/core';
import { type CanActivateFn, Router } from '@angular/router';
import { AuthService } from './auth.service';
import { ClubService } from './club.service';

/** Requires a session, else redirects to login (remembering the target). */
export const authGuard: CanActivateFn = async (_route, state) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  await auth.ready;
  return auth.isAuthenticated()
    ? true
    : router.createUrlTree(['/auth/login'], { queryParams: { next: state.url } });
};

/** Requires an active or paused club membership. */
export const memberGuard: CanActivateFn = async () => {
  const club = inject(ClubService);
  const router = inject(Router);
  try {
    await club.ensureLoaded();
  } catch (e) {
    // The no-access page re-checks and shows the error.
    console.error(e);
  }
  return club.hasAccess() ? true : router.createUrlTree(['/no-access']);
};

export const adminGuard: CanActivateFn = async () => {
  const club = inject(ClubService);
  const router = inject(Router);
  await club.ensureLoaded();
  return club.isAdmin() ? true : router.createUrlTree(['/']);
};

/** Signed-in users skip the login page. */
export const guestGuard: CanActivateFn = async () => {
  const auth = inject(AuthService);
  const router = inject(Router);
  await auth.ready;
  return auth.isAuthenticated() ? router.createUrlTree(['/']) : true;
};

/** Waits for the stored session (or one returned from Google) before rendering. */
export const authReadyGuard: CanActivateFn = async () => {
  await inject(AuthService).ready;
  return true;
};
