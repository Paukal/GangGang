import type { Routes } from '@angular/router';
import { adminGuard, authGuard, authReadyGuard, guestGuard, memberGuard } from './core/guards';

export const routes: Routes = [
  {
    path: 'auth',
    children: [
      {
        path: 'login',
        canActivate: [guestGuard],
        title: 'Sign in · GangGang',
        loadComponent: () => import('./features/auth/login').then((m) => m.Login),
      },
      {
        path: 'forgot-password',
        title: 'Reset password · GangGang',
        loadComponent: () =>
          import('./features/auth/forgot-password').then((m) => m.ForgotPassword),
      },
      {
        path: 'set-password',
        canActivate: [authReadyGuard],
        title: 'Choose password · GangGang',
        loadComponent: () => import('./features/auth/set-password').then((m) => m.SetPassword),
      },
      { path: '', pathMatch: 'full', redirectTo: 'login' },
    ],
  },
  {
    path: 'no-access',
    canActivate: [authGuard],
    title: 'No access · GangGang',
    loadComponent: () => import('./features/errors/error-pages').then((m) => m.NoAccess),
  },
  {
    path: '',
    canActivate: [authGuard, memberGuard],
    loadComponent: () => import('./core/layout/shell').then((m) => m.Shell),
    children: [
      {
        path: '',
        title: 'GangGang',
        loadComponent: () => import('./features/dashboard/dashboard').then((m) => m.Dashboard),
      },
      {
        path: 'availability',
        title: 'Availability · GangGang',
        loadComponent: () =>
          import('./features/availability/availability.page').then((m) => m.AvailabilityPage),
      },
      {
        path: 'rotation',
        title: 'Organizer rotation · GangGang',
        loadComponent: () =>
          import('./features/rotation/rotation.page').then((m) => m.RotationPage),
      },
      {
        path: 'events',
        title: 'Events · GangGang',
        loadComponent: () => import('./features/placeholder/coming-soon').then((m) => m.ComingSoon),
        data: {
          title: 'Events',
          icon: 'celebration',
          description: 'Events, RSVPs and Monthly Table are on the way.',
        },
      },
      {
        path: 'chat',
        title: 'Chat · GangGang',
        loadComponent: () => import('./features/placeholder/coming-soon').then((m) => m.ComingSoon),
        data: {
          title: 'Chat',
          icon: 'chat_bubble',
          description: 'Club chat channels are on the way.',
        },
      },
      {
        path: 'profile',
        title: 'Profile · GangGang',
        loadComponent: () => import('./features/profile/profile').then((m) => m.ProfilePage),
      },
      {
        path: 'members',
        title: 'Members · GangGang',
        loadComponent: () => import('./features/members/members').then((m) => m.MembersPage),
      },
      {
        path: 'admin',
        canActivate: [adminGuard],
        title: 'Administration · GangGang',
        loadComponent: () => import('./features/admin/admin-members').then((m) => m.AdminMembers),
      },
    ],
  },
  {
    path: '**',
    title: 'Not found · GangGang',
    loadComponent: () => import('./features/errors/error-pages').then((m) => m.NotFound),
  },
];
