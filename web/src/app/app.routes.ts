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
        path: 'fund',
        title: 'Club fund · GangGang',
        loadComponent: () => import('./features/fund/fund.page').then((m) => m.FundPage),
      },
      {
        path: 'leaderboard',
        title: 'Leaderboard · GangGang',
        loadComponent: () =>
          import('./features/scores/leaderboard.page').then((m) => m.LeaderboardPage),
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
        path: 'chat',
        title: 'Chat · GangGang',
        loadComponent: () => import('./features/chat/chat-list.page').then((m) => m.ChatListPage),
      },
      {
        // Members from the Chat tab: same list, with a Message button and no invite panel.
        path: 'chat/members/all',
        title: 'Members · GangGang',
        data: { chat: true },
        loadComponent: () => import('./features/members/members').then((m) => m.MembersPage),
      },
      {
        // "Share → GangGang" from another app (the service worker stores it, then opens this).
        path: 'share',
        title: 'Share · GangGang',
        loadComponent: () => import('./features/chat/share.page').then((m) => m.SharePage),
      },
      {
        path: 'chat/:slug',
        title: 'Chat · GangGang',
        loadComponent: () => import('./features/chat/channel.page').then((m) => m.ChannelPage),
      },
      {
        path: 'notifications',
        title: 'Notifications · GangGang',
        loadComponent: () =>
          import('./features/notifications/notifications.page').then((m) => m.NotificationsPage),
      },
      {
        path: 'settings',
        title: 'Notification settings · GangGang',
        loadComponent: () =>
          import('./features/notifications/settings.page').then((m) => m.SettingsPage),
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
        path: 'members/:userId',
        title: 'Member · GangGang',
        loadComponent: () =>
          import('./features/members/member-profile.page').then((m) => m.MemberProfilePage),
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
