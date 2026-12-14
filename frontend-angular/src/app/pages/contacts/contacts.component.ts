import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { FormBuilder, FormGroup, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { NzButtonModule } from 'ng-zorro-antd/button';
import { NzEmptyModule } from 'ng-zorro-antd/empty';
import { NzFormModule } from 'ng-zorro-antd/form';
import { NzIconModule } from 'ng-zorro-antd/icon';
import { NzInputModule } from 'ng-zorro-antd/input';
import { NzMessageService } from 'ng-zorro-antd/message';
import { NzModalModule } from 'ng-zorro-antd/modal';
import { NzPopconfirmModule } from 'ng-zorro-antd/popconfirm';
import { NzSpaceModule } from 'ng-zorro-antd/space';
import { NzTableModule } from 'ng-zorro-antd/table';
import { NzTagModule } from 'ng-zorro-antd/tag';
import { NzTooltipModule } from 'ng-zorro-antd/tooltip';
import { Contact } from '../../interfaces/contact.interface';
import { ContactService } from '../../services/contact.service';
import { EmailService } from '../../services/email.service';
import { ImapServerService } from '../../services/imap-server.service';

export type ContactSourceFilter = 'all' | 'manual' | 'sent' | 'received';

@Component({
  selector: 'app-contacts',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    ReactiveFormsModule,
    NzButtonModule,
    NzEmptyModule,
    NzFormModule,
    NzIconModule,
    NzInputModule,
    NzModalModule,
    NzPopconfirmModule,
    NzSpaceModule,
    NzTableModule,
    NzTagModule,
    NzTooltipModule,
  ],
  templateUrl: './contacts.component.html',
  styleUrl: './contacts.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ContactsComponent implements OnInit, OnDestroy {
  contacts: Contact[] = [];
  loading = true;
  searchQuery = '';
  sourceFilter: ContactSourceFilter = 'all';

  isModalVisible = false;
  saving = false;
  editingContact: Contact | null = null;
  form: FormGroup;

  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private contactService = inject(ContactService);
  private emailService = inject(EmailService);
  private imapService = inject(ImapServerService);
  private router = inject(Router);
  private fb = inject(FormBuilder);
  private msg = inject(NzMessageService);
  private cdr = inject(ChangeDetectorRef);

  constructor() {
    this.form = this.fb.group({
      name: [''],
      email: ['', [Validators.required, Validators.email]],
    });
  }

  ngOnInit(): void {
    this.loadContacts();
  }

  ngOnDestroy(): void {
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
    }
  }

  get filteredContacts(): Contact[] {
    if (this.sourceFilter === 'all') return this.contacts;
    return this.contacts.filter((c) => c.source === this.sourceFilter);
  }

  setSourceFilter(filter: ContactSourceFilter): void {
    this.sourceFilter = filter;
    this.cdr.markForCheck();
  }

  getSourceLabel(source: string): string {
    switch (source) {
      case 'manual':
        return 'Manuell';
      case 'sent':
        return 'Gesendet';
      case 'received':
        return 'Empfangen';
      default:
        return 'Automatisch';
    }
  }

  loadContacts(): void {
    this.loading = true;
    this.cdr.markForCheck();

    this.contactService.getContacts(this.searchQuery, 300).subscribe({
      next: (res) => {
        this.contacts = res.contacts || [];
        this.loading = false;
        this.cdr.markForCheck();
      },
      error: () => {
        this.loading = false;
        this.msg.error('Kontakte konnten nicht geladen werden.');
        this.cdr.markForCheck();
      },
    });
  }

  onSearchChange(value: string): void {
    this.searchQuery = value;
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
    }
    this.searchTimer = setTimeout(() => this.loadContacts(), 250);
  }

  clearSearch(): void {
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    this.searchQuery = '';
    this.loadContacts();
  }

  openCreateModal(): void {
    this.editingContact = null;
    this.form.reset({ name: '', email: '' });
    this.isModalVisible = true;
    this.cdr.markForCheck();
  }

  openEditModal(contact: Contact): void {
    this.editingContact = contact;
    this.form.reset({ name: contact.name || '', email: contact.email });
    this.isModalVisible = true;
    this.cdr.markForCheck();
  }

  closeModal(): void {
    this.isModalVisible = false;
    this.editingContact = null;
    this.cdr.markForCheck();
  }

  saveContact(): void {
    if (this.form.invalid) {
      Object.values(this.form.controls).forEach((c) => {
        c.markAsDirty();
        c.updateValueAndValidity({ onlySelf: true });
      });
      return;
    }

    const { name, email } = this.form.value as { name: string; email: string };
    this.saving = true;
    this.cdr.markForCheck();

    const request$ = this.editingContact
      ? this.contactService.updateContact(this.editingContact.id, email, name)
      : this.contactService.createContact(email, name);

    request$.subscribe({
      next: () => {
        this.saving = false;
        this.isModalVisible = false;
        this.msg.success(this.editingContact ? 'Kontakt aktualisiert.' : 'Kontakt hinzugefügt.');
        this.editingContact = null;
        this.loadContacts();
      },
      error: (err) => {
        this.saving = false;
        this.msg.error(err?.error?.message || 'Kontakt konnte nicht gespeichert werden.');
        this.cdr.markForCheck();
      },
    });
  }

  deleteContact(contact: Contact): void {
    this.contactService.deleteContact(contact.id).subscribe({
      next: () => {
        this.contacts = this.contacts.filter((c) => c.id !== contact.id);
        this.msg.success('Kontakt gelöscht.');
        this.cdr.markForCheck();
      },
      error: () => {
        this.msg.error('Kontakt konnte nicht gelöscht werden.');
      },
    });
  }

  composeToContact(contact: Contact): void {
    const server = this.emailService.getCurrentServer() || this.imapService.getDefaultServerName();
    if (!server) {
      this.msg.warning('Bitte zuerst einen E-Mail-Server konfigurieren.');
      return;
    }
    this.emailService.setComposeState({
      to: contact.email,
      subject: '',
      content: '',
      htmlContent: '',
    });
    this.router.navigate(['/email', server, 'compose']);
  }
}
