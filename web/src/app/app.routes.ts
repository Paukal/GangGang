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
      { path: '', pathMatch: 'full', redirectTo: 'login' },
    ],
  },
  {
    path: 'invite/:token',
    canActivate: [authReadyGuard],
    title: 'Invitation · GangGang',
    loadComponent: () => import('./features/invitations/invite.page').then((m) => m.InvitePage),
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
        loadComponent: () => import('./features/events/events.page').then((m) => m.EventsPage),
      },
      {
        path: 'events/new',
        title: 'New event · GangGang',
        loadComponent: () =>
          import('./features/events/event-form.page').then((m) => m.EventFormPage),
      },
      {
        path: 'events/:id',
        title: 'Event · GangGang',
        loadComponent: () =>
          import('./features/events/event-detail.page').then((m) => m.EventDetailPage),
      },
      {
        path: 'events/:id/edit',
        title: 'Edit event · GangGang',
        loadComponent: () =>
          import('./features/events/event-form.page').then((m) => m.EventFormPage),
      },
      {
        path: 'monthly-table',
        title: 'Monthly Table · GangGang',
        loadComponent: () =>
          import('./features/events/monthly-table.page').then((m) => m.MonthlyTablePage),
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
