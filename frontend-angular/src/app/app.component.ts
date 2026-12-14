import { CommonModule } from '@angular/common';
import { Component, OnInit, inject, ChangeDetectorRef, ChangeDetectionStrategy } from '@angular/core';
import { Router, RouterLink, RouterOutlet } from '@angular/router';
import { NzAlertModule } from 'ng-zorro-antd/alert';
import { NzButtonModule } from 'ng-zorro-antd/button';
import { NzIconModule } from 'ng-zorro-antd/icon';
import { NzLayoutModule } from 'ng-zorro-antd/layout';
import { NzMenuModule } from 'ng-zorro-antd/menu';
import { NzTooltipModule } from 'ng-zorro-antd/tooltip';
import { EmailService } from './services/email.service';
import { ImapServerService } from './services/imap-server.service';
import { SocketNotificationService } from './services/socket-notification.service';
import { environment } from '../environments/environment';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [
    CommonModule,
    RouterLink,
    RouterOutlet,
    NzIconModule,
    NzLayoutModule,
    NzMenuModule,
    NzButtonModule,
    NzAlertModule,
    NzTooltipModule
  ],
  templateUrl: './app.component.html',
  styleUrl: './app.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AppComponent implements OnInit {
  isCollapsed = false;
  servers$;
  mailboxes$;
  currentServer$;
  serverMailboxes$;
  syncStatus$;
  newArrivals$;
  socketConnected$;
  backendUrl = environment.apiUrl;
  backendError: string | null = null;

  private imapService = inject(ImapServerService);
  private emailService = inject(EmailService);
  private router = inject(Router);
  // Eager init: registers socket listeners (new-emails/outbox-updated)
  private socketNotificationService = inject(SocketNotificationService);
  private cdr = inject(ChangeDetectorRef);

  constructor() {
    this.servers$ = this.imapService.servers$;
    this.mailboxes$ = this.emailService.mailboxes$;
    this.currentServer$ = this.emailService.currentServer$;
    this.serverMailboxes$ = this.emailService.serverMailboxes$;
    this.syncStatus$ = this.emailService.syncStatus$;
    this.newArrivals$ = this.emailService.newArrivals$;
    this.socketConnected$ = this.socketNotificationService.connected$;
  }

  ngOnInit() {
    this.backendError = null;
    this.emailService.startSyncStatusPolling(15000);
    this.imapService.loadServers().subscribe({
      next: (servers) => {
        if (!servers || servers.length === 0) {
          this.router.navigate(['/settings/imap/add']);
          return;
        }

        servers.forEach(server => {
          this.emailService.loadMailboxesForServer(server.name).subscribe();
        });

        const defaultServerName = this.imapService.getDefaultServerName() || servers[0].name;
        this.emailService.initializeWithServer(defaultServerName).subscribe({
          next: (response) => {
            const targetServer = this.imapService.getDefaultServerName() || servers[0].name;
            if (response.mailboxes && response.mailboxes.length > 0) {
              const targetMailbox = response.mailboxes.find((m: string) => m.toUpperCase() === 'INBOX') || response.mailboxes[0];
              this.router.navigate(['/email', targetServer, 'mailbox'], { queryParams: { m: targetMailbox } });
            }
            this.cdr.markForCheck();
          },
          error: (err) => {
            console.error('Error during startup sequence:', err);
            this.backendError = `Mailboxen konnten nicht geladen werden (${this.backendUrl}).`;
            this.cdr.markForCheck();
          }
        });
      },
      error: (error) => {
        console.error('Error loading servers:', error);
        this.backendError = `Backend nicht erreichbar unter ${this.backendUrl}. Bitte VPN/Netzwerk und Backend-Deployment prüfen.`;
        this.cdr.markForCheck();
      }
    });
  }

  retryBackendConnection(): void {
    this.ngOnInit();
  }

  openCompose(): void {
    const targetServer = this.emailService.getCurrentServer() || this.imapService.getDefaultServerName();
    if (targetServer) {
      this.router.navigate(['/email', targetServer, 'compose']);
    }
  }

  refreshCurrentView(): void {
    this.emailService.triggerRefresh();
  }

  getMailboxIcon(mailbox: string): string {
    const name = mailbox.toLowerCase();
    if (name === 'inbox' || name.includes('posteingang')) return 'inbox';
    if (name.includes('sent') || name.includes('gesendet')) return 'send';
    if (name.includes('draft') || name.includes('entwurf') || name.includes('entwürfe')) return 'edit';
    if (name.includes('trash') || name.includes('papierkorb') || name.includes('deleted') || name.includes('gelöscht')) return 'delete';
    if (name.includes('spam') || name.includes('junk')) return 'stop';
    if (name.includes('star') || name.includes('flag') || name.includes('markiert')) return 'star';
    return 'folder';
  }

  onServerClick(serverName: string, event: Event): void {
    event.preventDefault();
    this.emailService.clearNewArrivals(serverName);

    this.emailService.initializeWithServer(serverName).subscribe({
      next: (response) => {
        if (response.mailboxes && response.mailboxes.length > 0) {
          const targetMailbox = response.mailboxes.find((m: string) => m.toUpperCase() === 'INBOX') || response.mailboxes[0];
          this.router.navigate(['/email', serverName, 'mailbox'], { queryParams: { m: targetMailbox } });
        }
        this.cdr.markForCheck();
      },
      error: (error) => {
        console.error(`Error loading mailboxes for ${serverName}:`, error);
        this.cdr.markForCheck();
      }
    });
  }
}
