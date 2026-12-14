import { CommonModule } from '@angular/common';
import { Component, ElementRef, EventEmitter, Input, OnInit, OnDestroy, Output, ViewChild, inject, ChangeDetectionStrategy, ChangeDetectorRef } from '@angular/core';
import { FormBuilder, FormGroup, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { NzAutocompleteModule } from 'ng-zorro-antd/auto-complete';
import { NzButtonModule } from 'ng-zorro-antd/button';
import { NzCardModule } from 'ng-zorro-antd/card';
import { NzCheckboxModule } from 'ng-zorro-antd/checkbox';
import { NzDividerModule } from 'ng-zorro-antd/divider';
import { NzRadioModule } from 'ng-zorro-antd/radio';
import { NzFormModule } from 'ng-zorro-antd/form';
import { NzIconModule } from 'ng-zorro-antd/icon';
import { NzInputModule } from 'ng-zorro-antd/input';
import { NzMessageService } from 'ng-zorro-antd/message';
import { NzPageHeaderModule } from 'ng-zorro-antd/page-header';
import { NzSpaceModule } from 'ng-zorro-antd/space';
import { NzTooltipModule } from 'ng-zorro-antd/tooltip';
import { forkJoin, map, Observable } from 'rxjs';
import { Attachment, ComposeState, SendEmailRequest } from '../../interfaces/email.interface';
import { Contact } from '../../interfaces/contact.interface';
import { ContactService } from '../../services/contact.service';
import { EmailService } from '../../services/email.service';
import { ImapServerService } from '../../services/imap-server.service';

@Component({
  selector: 'app-compose',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    ReactiveFormsModule,
    NzAutocompleteModule,
    NzFormModule,
    NzInputModule,
    NzButtonModule,
    NzIconModule,
    NzPageHeaderModule,
    NzCardModule,
    NzDividerModule,
    NzSpaceModule,
    NzCheckboxModule,
    NzRadioModule,
    NzTooltipModule
  ],
  templateUrl: './compose.component.html',
  styles: [`
    :host {
      display: block;
      height: 100%;
      background: var(--app-bg, #f5f7fa);
      overflow-y: auto;
    }

    .compose-wrapper {
      max-width: 900px;
      margin: 0 auto;
      padding: 16px 24px 24px;
    }

    .compose-wrapper.in-modal {
      padding: 0;
    }

    .draft-saved-badge {
      font-size: 12px;
      color: var(--app-text-muted);
      margin-left: 8px;
      font-weight: 400;
    }

    .to-label-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      width: 100%;
    }

    .drop-zone {
      border: 1px dashed var(--app-border-strong, #d9d9d9);
      border-radius: 8px;
      padding: 10px 12px;
      background: var(--app-surface-subtle, #fafafa);
      transition: border-color 0.2s, background 0.2s;
    }

    .drop-zone.dragging {
      border-color: var(--zinc-900);
      background: var(--zinc-100);
    }

    .drop-hint {
      font-size: 12px;
      color: var(--app-text-muted);
    }

    .attachment-chip {
      background: var(--app-surface, #fff);
      border: 1px solid var(--app-border-strong, #d9d9d9);
      border-radius: 6px;
      padding: 4px 8px;
      font-size: 13px;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }

    .attachment-chip-name {
      max-width: 200px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .attachment-chip-size {
      color: var(--app-text-muted, #8c8c8c);
      font-size: 12px;
    }

    .attachment-chip-remove {
      cursor: pointer;
      color: var(--app-text-muted, #8c8c8c);
    }

    .attachment-chip-remove:hover {
      color: var(--app-danger-color, #ff4d4f);
    }

    .original-attachments-list {
      padding-left: 24px;
      margin-top: 6px;
    }

    .original-attachment-item {
      color: var(--app-text-secondary, #595959);
      font-size: 13px;
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .translation-box {
      padding: 10px 12px;
      border: 1px solid var(--app-border-color, #f0f0f0);
      border-radius: 8px;
      background: var(--app-surface-subtle, #fafafa);
    }

    .translation-settings {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px 12px;
    }

    .translation-output-label {
      margin: 10px 0 4px;
      color: var(--app-text-secondary, #595959);
      font-weight: 500;
    }

    .translation-group {
      display: block;
      width: 100%;
    }

    .translation-option {
      display: block;
      width: 100%;
      margin-top: 8px;
    }

    .translation-option-label {
      display: block;
      margin-bottom: 4px;
    }

    .translation-output {
      display: block;
      width: 100%;
      box-sizing: border-box;
      margin-top: 4px;
      border: 1px solid var(--app-border-strong, #d9d9d9);
      border-radius: 6px;
      padding: 8px;
      min-height: 100px;
      background: var(--app-surface, #fff);
      color: var(--app-text-primary);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      word-break: break-word;
      line-height: 1.5;
      font-size: var(--ant-font-size, 14px);
      font-family: inherit;
    }

    .editor-shell {
      border: 1px solid var(--app-border-strong, #d9d9d9);
      border-radius: 8px;
      overflow: hidden;
      background: var(--app-surface, #fff);
      transition: border-color 0.2s, box-shadow 0.2s;
    }

    .editor-shell:focus-within {
      border-color: var(--zinc-400);
      box-shadow: 0 0 0 2px rgba(24, 24, 27, 0.1);
    }

    .editor-toolbar {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 2px;
      padding: 4px 8px;
      border-bottom: 1px solid var(--app-border-color, #f0f0f0);
      background: var(--app-surface-subtle, #fafafa);
    }

    .editor-content {
      padding: 10px 12px;
      min-height: 260px;
      max-height: 520px;
      overflow-y: auto;
      outline: none;
      line-height: 1.6;
      font-size: 14px;
      color: var(--app-text-primary);
    }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ComposeComponent implements OnInit, OnDestroy {
  form: FormGroup;
  @Input() serverId: string | null = null;
  @Input() initialState: ComposeState | null = null;
  @Input() isModal = false;

  @Output() cancel = new EventEmitter<void>();
  @Output() sendSuccess = new EventEmitter<void>();
  @ViewChild('editor') editorRef?: ElementRef<HTMLDivElement>;

  isReply = false;
  pageTitle = 'Neue Nachricht';
  fromAddress: string | null = null;
  initialContent = '';
  originalAttachments: Attachment[] = [];
  includeOriginalAttachments = true;

  // Translation
  availableLanguages = [
    { code: 'en', label: 'English' },
    { code: 'it', label: 'Italiano' },
  ];
  selectedTargetLanguages: string[] = ['en'];
  translations: { language: string; code: string; text: string }[] = [];
  selectedTranslationCode: string | null = null;
  translating = false;
  showTranslationPanel = false;

  // Contact suggestions for recipient autocomplete
  contactSuggestions: Contact[] = [];
  private contactSearchTimer: ReturnType<typeof setTimeout> | null = null;

  // Draft & Compose UI state
  showCcBcc = false;
  isDraggingFile = false;
  lastSavedTime: string | null = null;
  private draftId: number | null = null;
  private autosaveTimer: ReturnType<typeof setInterval> | null = null;

  private fb = inject(FormBuilder);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private msg = inject(NzMessageService);
  private contactService = inject(ContactService);
  private emailService = inject(EmailService);
  private imapService = inject(ImapServerService);
  private cdr = inject(ChangeDetectorRef);

  constructor() {
    this.form = this.fb.group({
      to: ['', [Validators.required, Validators.email]],
      cc: [''],
      bcc: [''],
      subject: ['', [Validators.required]],
      content: ['', [Validators.required]]
    });
  }

  ngOnInit() {
    // If used as a modal, Inputs are already set
    if (this.isModal) {
      this.loadFromAddress();
      if (this.initialState) {
        this.handleComposeState(this.initialState);
      }
    } else {
      // Route-based initialization
      this.route.parent?.params.subscribe(params => {
        this.serverId = params['serverId'];
        this.loadFromAddress();
        this.cdr.markForCheck();
      });

      // Check service state
      const state = this.emailService.getComposeState();
      if (state) {
        this.handleComposeState(state);
      }

      // Fallback to query params
      this.route.queryParams.subscribe(params => {
        this.handleComposeState(params);
        this.cdr.markForCheck();
      });
    }

    // Autosave drafts every 30 seconds
    this.autosaveTimer = setInterval(() => {
      this.doSaveDraft(true);
    }, 30000);
  }

  ngOnDestroy() {
    if (this.autosaveTimer) {
      clearInterval(this.autosaveTimer);
    }
    if (this.contactSearchTimer) {
      clearTimeout(this.contactSearchTimer);
    }
  }

  onRecipientInput(event: Event): void {
    const value = (event.target as HTMLInputElement | null)?.value ?? '';
    if (this.contactSearchTimer) {
      clearTimeout(this.contactSearchTimer);
    }
    this.contactSearchTimer = setTimeout(() => this.loadContactSuggestions(value), 200);
  }

  loadContactSuggestions(query: string): void {
    this.contactService.getContacts(query, 10).subscribe({
      next: (res) => {
        this.contactSuggestions = res.contacts || [];
        this.cdr.markForCheck();
      },
      error: () => {
        this.contactSuggestions = [];
        this.cdr.markForCheck();
      },
    });
  }

  loadFromAddress() {
    if (this.serverId) {
      this.imapService.servers$.subscribe(servers => {
        const server = servers.find(s => s.name === this.serverId);
        if (server) {
          // Prefer SMTP user, fallback to IMAP user
          this.fromAddress = server.smtp_user || server.user;
          this.cdr.markForCheck();
        }
      });
    }
  }

  handleComposeState(params: Partial<ComposeState> | Record<string, string>) {
    // Draft resumption: prefill form from draft data
    const draftIdParam = params['draftId'];
    if (draftIdParam !== undefined && draftIdParam !== null && String(draftIdParam).trim() !== '') {
      this.draftId = Number(draftIdParam);
      const draftContent = params['htmlContent'] || params['content'] || '';
      this.initialContent = draftContent;
      this.form.patchValue({
        to: params['to'] || '',
        subject: params['subject'] || '',
        content: draftContent,
      });
      if (!params['action']) {
        this.pageTitle = 'Entwurf';
        this.cdr.markForCheck();
        return;
      }
    }

    if (params['action']) {
      if (params['action'] === 'reply') {
        this.isReply = true;
        this.pageTitle = 'Antworten';
      } else if (params['action'] === 'forward') {
        this.isReply = false;
        this.pageTitle = 'Weiterleiten';
      }

      const content = params['htmlContent'] || params['content'] || '';
      this.initialContent = content;

      this.form.patchValue({
        to: params['to'] || '',
        subject: params['subject'] || '',
        content: content
      });

      if (params['attachments'] && Array.isArray(params['attachments'])) {
        this.attachments.push(...params['attachments']);
      }

      if (params['originalAttachments'] && Array.isArray(params['originalAttachments'])) {
        this.originalAttachments = params['originalAttachments'];
      }
      this.cdr.markForCheck();
    } else if (params['to'] || params['subject']) {
      this.form.patchValue({
        to: params['to'] || '',
        subject: params['subject'] || '',
      });
      this.cdr.markForCheck();
    }
  }

  attachments: File[] = [];

  onFileSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    const files: FileList | null = input.files;
    if (files) {
      for (let i = 0; i < files.length; i++) {
        const file = files.item(i);
        if (file) {
          this.attachments.push(file);
        }
      }
    }
    // Reset inputs value to allow selecting the same file again if needed
    input.value = '';
    this.cdr.markForCheck();
  }

  removeAttachment(index: number) {
    this.attachments.splice(index, 1);
    this.cdr.markForCheck();
  }

  toggleCcBcc(): void {
    this.showCcBcc = !this.showCcBcc;
    this.cdr.markForCheck();
  }

  onDragOver(event: DragEvent): void {
    event.preventDefault();
    event.stopPropagation();
    if (!this.isDraggingFile) {
      this.isDraggingFile = true;
      this.cdr.markForCheck();
    }
  }

  onDragLeave(event: DragEvent): void {
    event.preventDefault();
    event.stopPropagation();
    if (this.isDraggingFile) {
      this.isDraggingFile = false;
      this.cdr.markForCheck();
    }
  }

  onFileDrop(event: DragEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.isDraggingFile = false;
    const files = event.dataTransfer?.files;
    if (files && files.length > 0) {
      for (let i = 0; i < files.length; i++) {
        const file = files.item(i);
        if (file) {
          this.attachments.push(file);
        }
      }
    }
    this.cdr.markForCheck();
  }

  onCancel() {
    if (this.isModal) {
      this.cancel.emit();
    } else {
      this.router.navigate(['../inbox'], { relativeTo: this.route });
    }
  }

  private getPlainText(): string {
    // Prefer the rendered contenteditable element: innerText keeps the visible
    // line breaks (Enter creates <div>/<br>) and therefore the original formatting.
    const editable = document.getElementById('content');
    if (editable && editable.getAttribute('contenteditable') === 'true' && editable.innerText.trim()) {
      return editable.innerText.replace(/\r\n/g, '\n').trim();
    }

    const html = this.form.get('content')?.value || '';
    const div = document.createElement('div');
    div.innerHTML = html;
    div.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
    div.querySelectorAll('p, div, li, tr').forEach((el) => {
      el.appendChild(document.createTextNode('\n'));
    });
    return (div.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
  }

  /**
   * Converts plain text to simple, safely escaped HTML so recipients keep
   * paragraphs and line breaks when their mail client renders HTML.
   */
  private plainTextToHtml(text: string): string {
    const escaped = text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

    return escaped
      .split(/\n{2,}/)
      .map((paragraph) => `<p>${paragraph.replace(/\n/g, '<br>')}</p>`)
      .join('');
  }

  toggleTranslationPanel() {
    this.showTranslationPanel = !this.showTranslationPanel;
    this.cdr.markForCheck();
  }

  onLanguageToggle(code: string, checked: boolean) {
    if (checked) {
      if (!this.selectedTargetLanguages.includes(code)) this.selectedTargetLanguages.push(code);
    } else {
      this.selectedTargetLanguages = this.selectedTargetLanguages.filter((c) => c !== code);
    }
  }

  translateText() {
    const text = this.getPlainText();
    if (!text) {
      this.msg.warning('Bitte zuerst Text eingeben.');
      return;
    }
    if (this.selectedTargetLanguages.length === 0) {
      this.msg.warning('Bitte mindestens eine Zielsprache auswählen.');
      return;
    }
    this.translating = true;
    this.cdr.markForCheck();
    this.emailService.translateText(text, this.selectedTargetLanguages).subscribe({
      next: (res) => {
        this.translations = res.translations || [];
        this.selectedTranslationCode = this.translations.length ? this.translations[0].code : null;
        this.showTranslationPanel = true;
        this.translating = false;
        this.cdr.markForCheck();
      },
      error: () => {
        this.translating = false;
        this.msg.error('Übersetzung fehlgeschlagen.');
        this.cdr.markForCheck();
      },
    });
  }

  onSend() {
    if (this.form.valid) {
      if (!this.fromAddress) {
        this.msg.error('Absenderadresse konnte nicht ermittelt werden. Bitte Serverkonfiguration prüfen.');
        return;
      }

      const formValue = this.form.value;
      const plainText = this.getPlainText();
      const editorHtml = this.form.get('content')?.value || '';
      const selectedTranslation = this.translations.find((t) => t.code === this.selectedTranslationCode);
      const contentToSend = selectedTranslation ? selectedTranslation.text : plainText;
      // Keep the original editor formatting for normal mails; translated mails
      // use safely generated HTML that preserves paragraphs and line breaks.
      const htmlToSend = selectedTranslation
        ? this.plainTextToHtml(contentToSend)
        : (editorHtml.includes('<') ? editorHtml : this.plainTextToHtml(contentToSend));

      const emailData: SendEmailRequest = {
        server: this.serverId,
        to: formValue.to,
        cc: formValue.cc?.trim() || undefined,
        bcc: formValue.bcc?.trim() || undefined,
        subject: formValue.subject,
        content: contentToSend,
        htmlContent: htmlToSend,
        from: this.fromAddress,
        originalText: selectedTranslation ? plainText : undefined,
        translationLanguage: selectedTranslation ? selectedTranslation.language : undefined,
      };

      if (!this.serverId) {
        this.msg.error('Kein Server ausgewählt. Bitte Konfiguration überprüfen.');
        return;
      }

      const sendEmailFn = (allAttachments: File[]) => {
        this.emailService.sendEmail(emailData, allAttachments).subscribe({
          next: () => {
            // Delete the draft if this email originated from one
            if (this.serverId && this.draftId) {
              this.emailService.deleteDraft(this.serverId, this.draftId).subscribe();
              this.draftId = null;
            }
            this.msg.remove();
            this.msg.success('E-Mail wurde zum Versand eingereiht und wird im Hintergrund gesendet.');
            if (this.isModal) {
              this.sendSuccess.emit();
            } else {
              this.router.navigate(['../inbox'], { relativeTo: this.route });
            }
            this.cdr.markForCheck();
          },
          error: (err) => {
            this.msg.remove();
            console.error('Failed to send email:', err);
            this.msg.error('E-Mail konnte nicht gesendet werden. Bitte erneut versuchen.');
            this.cdr.markForCheck();
          }
        });
      };

      this.msg.loading('E-Mail wird gesendet...', { nzDuration: 0 });

      // Determine if we need to download original attachments
      if (this.includeOriginalAttachments && this.originalAttachments.length > 0) {
        const downloads = this.originalAttachments.map(att =>
          this.emailService.downloadAttachment(this.serverId!, att.id).pipe(
            map(blob => new File([blob], att.filename, { type: att.mimeType }))
          )
        );

        forkJoin(downloads).subscribe({
          next: (originalFiles) => {
            const allFiles = [...this.attachments, ...originalFiles];
            sendEmailFn(allFiles);
          },
          error: (err) => {
            this.msg.remove();
            console.error('Failed to download original attachments:', err);
            this.msg.error('Originalanhänge konnten nicht geladen werden. E-Mail wurde nicht gesendet.');
          }
        });
      } else {
        sendEmailFn(this.attachments);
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

  onDiscard() {
    this.onCancel();
  }

  // ── Drafts ────────────────────────────────────────────────────────────────

  onSaveDraft() {
    this.doSaveDraft(false);
  }

  private buildDraftPayload() {
    const v = this.form.value;
    const content = v.content || '';
    return {
      to: v.to || '',
      cc: v.cc || '',
      bcc: v.bcc || '',
      subject: v.subject || '',
      content,
      htmlContent: content.includes('<')
        ? content
        : `<p>${content.replace(/\n/g, '<br>')}</p>`,
    };
  }

  private doSaveDraft(silent: boolean) {
    if (!this.serverId) return;

    const payload = this.buildDraftPayload();
    const hasContent = !!(
      payload.to.trim() ||
      payload.subject.trim() ||
      payload.content.replace(/<[^>]*>/g, '').trim()
    );
    if (!hasContent) return; // Nothing worth saving yet

    const request: Observable<{ success: boolean; message?: string; draftId?: number }> = this.draftId
      ? this.emailService.updateDraft(this.serverId, this.draftId, payload)
      : this.emailService.createDraft(this.serverId, payload);

    request.subscribe({
      next: (res) => {
        if (!this.draftId && res.draftId) {
          this.draftId = res.draftId;
        }
        this.lastSavedTime = new Date().toLocaleTimeString('de-DE', {
          hour: '2-digit',
          minute: '2-digit',
        });
        if (!silent) {
          this.msg.success('Entwurf gespeichert');
        }
        this.cdr.markForCheck();
      },
      error: (err) => {
        console.error('Failed to save draft:', err);
        if (!silent) {
          this.msg.error('Entwurf konnte nicht gespeichert werden');
        }
      },
    });
  }

  onContentChange(event: Event) {
    const html = (event.target as HTMLElement).innerHTML;
    this.form.get('content')?.setValue(html, { emitEvent: false });
  }

  applyFormat(command: 'bold' | 'italic' | 'underline' | 'insertUnorderedList' | 'insertOrderedList'): void {
    const editor = this.editorRef?.nativeElement;
    if (!editor) return;
    editor.focus();
    document.execCommand(command, false);
    this.form.get('content')?.setValue(editor.innerHTML, { emitEvent: false });
  }

  insertLink(): void {
    const editor = this.editorRef?.nativeElement;
    if (!editor) return;
    const url = window.prompt('Link-Adresse (https://…):');
    if (url && /^https?:\/\//i.test(url.trim())) {
      editor.focus();
      document.execCommand('createLink', false, url.trim());
      this.form.get('content')?.setValue(editor.innerHTML, { emitEvent: false });
    }
  }
}
