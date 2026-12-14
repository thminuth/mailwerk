import { Injectable, inject } from '@angular/core';
import { Socket } from 'ngx-socket-io';
import { BehaviorSubject } from 'rxjs';
import { NzMessageService } from 'ng-zorro-antd/message';
import { NzNotificationService } from 'ng-zorro-antd/notification';
import { EmailService } from './email.service';
import {
  NewEmailsSocketEvent,
  OutboxUpdatedSocketEvent,
} from '../interfaces/email.interface';

@Injectable({
  providedIn: 'root'
})
export class SocketNotificationService {

  private socket = inject(Socket);
  private message = inject(NzMessageService);
  private notification = inject(NzNotificationService);
  private emailService = inject(EmailService);

  /** Realtime connection state for UI status display. */
  private connectedSubject = new BehaviorSubject<boolean>(false);
  public connected$ = this.connectedSubject.asObservable();
  public lastError: string | null = null;

  constructor() {
    this.initListeners();
  }

  private initListeners() {
    // Socket listeners initialized

    // Debug: Connection status
    let hasConnectedOnce = false;
    this.socket.on('connect', () => {
      this.connectedSubject.next(true);
      this.lastError = null;
      this.message.success('Verbunden mit Mail-Server (Echtzeit aktiv)');
      if (hasConnectedOnce) {
        // Reconnect: catch up on any emails processed during connection outage
        this.emailService.triggerRefresh();
      }
      hasConnectedOnce = true;
    });

    if (typeof window !== 'undefined') {
      window.addEventListener('focus', () => {
        if (this.connectedSubject.value) {
          this.emailService.triggerRefresh();
        }
      });
    }

    this.socket.on('connect_error', (error: unknown) => {
      this.connectedSubject.next(false);
      const errMessage =
        error instanceof Error
          ? error.message
          : typeof error === 'object' && error && 'message' in error
            ? String((error as { message: unknown }).message)
            : String(error);
      this.lastError = errMessage;
      console.error('[Socket] Connection error:', error);
    });

    this.socket.on('disconnect', (reason: string) => {
      this.connectedSubject.next(false);
      console.warn('[Socket] Disconnected:', reason);
    });

    // Event for new emails (emitted ONLY after ALL servers and ALL AI analysis jobs finish)
    this.socket.fromEvent<NewEmailsSocketEvent>('new-emails').subscribe((data) => {
      // Trigger UI refresh (clears cache so the next load hits the server)
      this.emailService.triggerRefresh();

      // Grünen Neu-Punkt für den betroffenen Server setzen (wird beim Öffnen/Lesen entfernt)
      if (data?.server) {
        this.emailService.markNewArrivals(data.server, data.count || 1);
      }

      const serverText = data.server ? `Server: ${data.server}` : `${data.serversCount || 1} Server`;
      const countText = data.count ? `${data.count} neue E-Mail(s)` : 'Neue E-Mails';
      const bodyText = `${serverText}: ${countText} wurden vollständig empfangen, analysiert und übersetzt.`;

      // Show in-app notification (visible when window is open)
      this.notification.success(
        'Neue E-Mails vollständig verarbeitet',
        bodyText,
        {
          nzPlacement: 'topRight',
          nzDuration: 6000
        }
      );
    });

    // Event for outbox queue status changes (async SMTP dispatch)
    this.initOutboxListener();
  }

  private lastOutboxCounts = { pending: 0, sent: 0, failed: 0 };

  private initOutboxListener() {
    this.socket.fromEvent<OutboxUpdatedSocketEvent>('outbox-updated').subscribe((data) => {
      const prev = this.lastOutboxCounts;
      this.lastOutboxCounts = {
        pending: data?.pending || 0,
        sent: data?.sent || 0,
        failed: data?.failed || 0,
      };

      // Notify only on transitions (not on the initial state)
      if (this.lastOutboxCounts.sent > prev.sent) {
        const title = 'E-Mail gesendet';
        const body = 'Ihre E-Mail wurde erfolgreich versendet.';
        this.notification.success(title, body, { nzPlacement: 'topRight', nzDuration: 4000 });
      }
      if (this.lastOutboxCounts.failed > prev.failed) {
        const title = 'E-Mail-Versand fehlgeschlagen';
        const body =
          'Der Versand einer E-Mail ist auch nach mehreren Versuchen fehlgeschlagen. Bitte Outbox prüfen.';
        this.notification.warning(title, body, { nzPlacement: 'topRight', nzDuration: 0 });
      }
    });
  }
}
