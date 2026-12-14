import { ChangeDetectionStrategy, Component, OnInit, inject } from '@angular/core';
import { Router } from '@angular/router';
import { NzSpinModule } from 'ng-zorro-antd/spin';
import { ImapServerService } from '../../services/imap-server.service';

@Component({
  selector: 'app-home',
  standalone: true,
  imports: [NzSpinModule],
  template: `
    <div class="home-redirect">
      <nz-spin nzSimple nzSize="large"></nz-spin>
      <p class="home-redirect-text">Postfach wird geladen…</p>
    </div>
  `,
  styles: [`
    :host {
      display: block;
      height: 100%;
    }
    .home-redirect {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 12px;
      height: 100%;
      color: var(--app-text-muted);
    }
    .home-redirect-text {
      margin: 0;
      font-size: 14px;
    }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class HomeComponent implements OnInit {
  private router = inject(Router);
  private imapService = inject(ImapServerService);

  ngOnInit() {
    // Wait for servers to load, then navigate.
    // NOTE: mailbox routes expect the server NAME (not the numeric id),
    // because every API call uses it to open data/server_<name>.db.
    this.imapService.servers$.subscribe(servers => {
      if (servers.length > 0) {
        const defaultServer = this.imapService.getDefaultServer();
        const targetName = defaultServer?.name || servers[0].name;
        this.router.navigate(['/email', targetName, 'mailbox'], { queryParams: { m: 'INBOX' } });
      } else {
        // No servers configured, go to add server
        this.router.navigate(['/settings/imap/add']);
      }
    });
  }
}
