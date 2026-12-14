import { Routes } from '@angular/router';

export const routes: Routes = [
  {
    path: '',
    pathMatch: 'full',
    loadComponent: () => import('./pages/home/home.component').then(m => m.HomeComponent)
  },
  {
    path: 'email/:serverId',
    children: [
      {
        path: 'compose',
        loadComponent: () => import('./pages/compose/compose.component').then(m => m.ComposeComponent)
      },
      {
        path: 'inbox',
        loadChildren: () =>
          import('./pages/inbox/inbox.routes').then((m) => m.INBOX_ROUTES),
      },
      {
        path: 'sent',
        loadChildren: () =>
          import('./pages/inbox/inbox.routes').then((m) => m.INBOX_ROUTES),
      },
      {
        path: 'drafts',
        loadChildren: () =>
          import('./pages/inbox/inbox.routes').then((m) => m.INBOX_ROUTES),
      },
      {
        path: 'trash',
        loadChildren: () =>
          import('./pages/inbox/inbox.routes').then((m) => m.INBOX_ROUTES),
      },
      {
        path: 'spam',
        loadChildren: () =>
          import('./pages/inbox/inbox.routes').then((m) => m.INBOX_ROUTES),
      },
      {
        path: 'starred',
        loadChildren: () =>
          import('./pages/inbox/inbox.routes').then((m) => m.INBOX_ROUTES),
      },
      {
        path: 'archive',
        loadChildren: () =>
          import('./pages/inbox/inbox.routes').then((m) => m.INBOX_ROUTES),
      },
      {
        path: 'mailbox',
        loadChildren: () =>
          import('./pages/inbox/inbox.routes').then((m) => m.INBOX_ROUTES),
      }
    ]
  },
  {
    path: 'contacts',
    loadComponent: () =>
      import('./pages/contacts/contacts.component').then((m) => m.ContactsComponent),
  },
  {
    path: 'settings',
    loadChildren: () =>
      import('./pages/settings/settings.routes').then((m) => m.SETTINGS_ROUTES),
  },
];
