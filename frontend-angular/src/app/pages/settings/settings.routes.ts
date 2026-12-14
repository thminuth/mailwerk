import { Routes } from '@angular/router';

export const SETTINGS_ROUTES: Routes = [
  {
    path: 'imap/add',
    loadComponent: () => import('./imap-server-form/imap-server-form.component').then(m => m.ImapServerFormComponent)
  },
  {
    path: 'imap/:id',
    loadComponent: () => import('./imap-server-form/imap-server-form.component').then(m => m.ImapServerFormComponent)
  }
];
