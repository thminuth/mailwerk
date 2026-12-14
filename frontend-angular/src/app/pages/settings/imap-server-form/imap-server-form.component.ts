
import { Component, OnInit, inject, ChangeDetectionStrategy, ChangeDetectorRef } from '@angular/core';
import { FormBuilder, FormGroup, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { NzButtonModule } from 'ng-zorro-antd/button';
import { NzCardModule } from 'ng-zorro-antd/card';
import { NzCheckboxModule } from 'ng-zorro-antd/checkbox';
import { NzDividerModule } from 'ng-zorro-antd/divider';
import { NzFormModule } from 'ng-zorro-antd/form';
import { NzGridModule } from 'ng-zorro-antd/grid';
import { NzIconModule } from 'ng-zorro-antd/icon';
import { NzInputModule } from 'ng-zorro-antd/input';
import { NzMessageService } from 'ng-zorro-antd/message';
import { NzRadioModule } from 'ng-zorro-antd/radio';
import { NzTabsModule } from 'ng-zorro-antd/tabs';
import { finalize } from 'rxjs/operators';
import { EmailService } from '../../../services/email.service';
import { ImapServerService } from '../../../services/imap-server.service';

interface MailboxOption {
  label: string;
  value: string;
  checked: boolean;
}

@Component({
  selector: 'app-imap-server-form',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    FormsModule,
    NzFormModule,
    NzInputModule,
    NzButtonModule,
    NzCheckboxModule,
    NzCardModule,
    NzGridModule,
    NzRadioModule,
    NzTabsModule,
    NzIconModule,
    NzDividerModule
  ],
  templateUrl: './imap-server-form.component.html',
  styleUrls: ['./imap-server-form.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ImapServerFormComponent implements OnInit {
  form: FormGroup;
  isEditMode = false;
  serverId: number | null = null;
  serverName: string | null = null;
  loading = false;

  mailboxOptions: MailboxOption[] = [];
  reloading = false;
  mailboxesLoaded = false;
  allMailboxesChecked = false;
  indeterminate = false;

  private fb = inject(FormBuilder);
  private imapService = inject(ImapServerService);
  private emailService = inject(EmailService);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private msg = inject(NzMessageService);
  private cdr = inject(ChangeDetectorRef);

  constructor() {
    this.form = this.fb.group({
      name: ['', [Validators.required]],
      isDefault: [0], // 0/1
      // IMAP
      host: ['', [Validators.required]],
      port: [993, [Validators.required]],
      user: ['', [Validators.required]],
      pass: [''], // Optional - uses stored password if not changed
      secure: [1], // 0/1

      // SMTP
      smtp_host: ['', [Validators.required]],
      smtp_port: [465, [Validators.required]],
      smtp_user: ['', [Validators.required]],
      smtp_pass: [''],
      smtp_secure: [1] // 0/1
    });
  }

  ngOnInit(): void {
    this.route.params.subscribe(params => {
      // Reset mailbox state when changing servers
      this.mailboxOptions = [];
      this.mailboxesLoaded = false;
      this.allMailboxesChecked = false;
      this.indeterminate = false;

      if (params['id']) {
        this.isEditMode = true;
        this.serverId = Number(params['id']);
        this.loadServerDetails(this.serverId!);
      } else {
        this.isEditMode = false;
        this.serverId = null;
        this.serverName = null;
        this.form.reset({
          port: 993,
          secure: 1,
          smtp_port: 465,
          smtp_secure: 1,
          isDefault: 0
        });
      }
      this.cdr.markForCheck();
    });
  }

  loadServerDetails(id: number): void {
    const server = this.imapService.getServer(id);
    if (server) {
      this.serverName = server.name;
      this.form.patchValue(server);
      this.loadMailboxesFromServer(server.name, server.mailboxes, true);
    } else {
      this.msg.error('Server nicht gefunden');
      this.router.navigate(['/']);
    }
  }

  onSubmit(): void {
    if (this.form.valid) {
      this.loading = true;
      // Convert boolean/truthy to 1/0
      const formValue = {
        ...this.form.value,
        isDefault: this.form.value.isDefault ? 1 : 0,
        secure: this.form.value.secure ? 1 : 0,
        smtp_secure: this.form.value.smtp_secure ? 1 : 0
      };

      if (this.isEditMode && this.serverId) {
        let selectedMbs: string[] | undefined;
        if (this.mailboxesLoaded) {
          selectedMbs = this.mailboxOptions.filter(o => o.checked).map(o => o.value);
        }

        this.imapService.updateServer(this.serverId, formValue, selectedMbs).subscribe({
          next: (response) => {
            this.loading = false;
            this.msg.success(response.message || 'Server erfolgreich aktualisiert');
            this.cdr.markForCheck();
          },
          error: (error) => {
            this.loading = false;
            this.msg.error(error.message || 'Server konnte nicht aktualisiert werden');
            this.cdr.markForCheck();
          }
        });
      } else {
        this.imapService.addServer(formValue).subscribe({
          next: (response) => {
            this.loading = false;
            // Clear mailboxes to avoid showing old server's mailboxes
            this.emailService.clearMailboxes();

            this.msg.success(response.message || 'Server erfolgreich hinzugefügt');
            this.form.reset({
              port: 993,
              secure: 1,
              smtp_port: 465,
              smtp_secure: 1,
              isDefault: 0
            });
            this.cdr.markForCheck();
          },
          error: (error) => {
            this.loading = false;
            this.msg.error(error.message || 'Server konnte nicht hinzugefügt werden');
            this.cdr.markForCheck();
          }
        });
      }
    } else {
      Object.values(this.form.controls).forEach(control => {
        if (control.invalid) {
          control.markAsDirty();
          control.updateValueAndValidity({ onlySelf: true });
        }
      });
    }
  }

  onDelete(): void {
    if (this.isEditMode && this.serverName) {
      this.loading = true;
      this.imapService.deleteServer(this.serverName).subscribe({
        next: (response) => {
          this.loading = false;
          this.msg.success(response.message || 'Server erfolgreich gelöscht');
          this.router.navigate(['/']);
          this.cdr.markForCheck();
        },
        error: (error) => {
          this.loading = false;
          this.msg.error(error.message || 'Server konnte nicht gelöscht werden');
          this.cdr.markForCheck();
        }
      });
    }
  }

  onReloadConfig(): void {
    if (!this.serverName) return;
    this.loadMailboxesFromServer(this.serverName, undefined, false);
  }

  private loadMailboxesFromServer(serverName: string, selectedMbs?: string[], silent: boolean = false): void {
    this.reloading = true;

    this.emailService.fetchOriginalServerMailboxes(serverName).pipe(
      finalize(() => {
        this.reloading = false;
        this.cdr.markForCheck();
      })
    ).subscribe({
      next: (res) => {
        if (res.success && res.mailboxes) {
          this.mailboxOptions = res.mailboxes.map(mb => {
            let isChecked = true;
            if (selectedMbs) {
              isChecked = selectedMbs.includes(mb);
            }
            return { label: mb, value: mb, checked: isChecked };
          });
          this.mailboxesLoaded = true;
          this.updateAllChecked();
          const count = res.mailboxes.length;
          if (!silent) {
            this.msg.success(`Erfolgreich ${count} Mailbox(en) vom Server geladen.`);
          }
        } else {
          if (!silent) {
            this.msg.error('Fehler beim Laden der Mailboxen vom Server.');
          }
        }
        this.cdr.markForCheck();
      },
      error: () => {
        if (!silent) {
          this.msg.error('Fehler beim Verbinden mit dem Mailserver.');
        }
        this.cdr.markForCheck();
      }
    });
  }

  updateAllChecked(): void {
    if (this.mailboxOptions.length === 0) {
      this.allMailboxesChecked = false;
      this.indeterminate = false;
      return;
    }
    if (this.mailboxOptions.every(item => item.checked)) {
      this.allMailboxesChecked = true;
      this.indeterminate = false;
    } else if (this.mailboxOptions.every(item => !item.checked)) {
      this.allMailboxesChecked = false;
      this.indeterminate = false;
    } else {
      this.allMailboxesChecked = false;
      this.indeterminate = true;
    }
    this.cdr.markForCheck();
  }

  onAllChecked(checked: boolean): void {
    this.mailboxOptions.forEach(item => item.checked = checked);
    this.updateAllChecked();
    this.cdr.markForCheck();
  }
}

