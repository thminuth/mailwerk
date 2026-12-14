import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject, OnDestroy } from '@angular/core';
import { BehaviorSubject, Observable, of, interval, Subscription } from 'rxjs';
import { map, tap, catchError, switchMap } from 'rxjs/operators';
import { environment } from '../../environments/environment';
import {
  Email,
  MailboxResponse,
  ReloadConfigResponse,
  ServerEmail,
  ServerEmailResponse,
  ComposeState,
  Draft,
  ApiResponse,
  SendEmailRequest,
  SendEmailResponse,
  Attachment,
  ServerAttachment,
  AttachmentSummaryResponse,
  AttachmentOcrResponse,
  EmailRecipient,
  TranslateEmailResponse,
} from '../interfaces/email.interface';

export interface SyncStatus {
  success: boolean;
  isSyncRunning: boolean;
  totalPending: number;
  perServer: Record<string, number>;
  totalPerServer?: Record<string, number>;
  unreadPerServer?: Record<string, number>;
  mailboxesPerServer?: Record<string, string[]>;
  lastRunAt: string | null;
  lastCompleteAt: string | null;
  idle: boolean;
}

@Injectable({
  providedIn: 'root',
})
export class EmailService implements OnDestroy {
  // State management for mailboxes
  private mailboxesSubject = new BehaviorSubject<string[]>([]);
  public mailboxes$ = this.mailboxesSubject.asObservable();

  private currentServerSubject = new BehaviorSubject<string | null>(null);
  public currentServer$ = this.currentServerSubject.asObservable();

  // Store mailboxes per server: { 'serverName': ['INBOX', 'Sent'] }
  private serverMailboxesSubject = new BehaviorSubject<
    Record<string, string[]>
  >({});
  public serverMailboxes$ = this.serverMailboxesSubject.asObservable();

  // Trigger for components to reload their current view
  private refreshTriggerSubject = new BehaviorSubject<void>(undefined);
  public refreshTrigger$ = this.refreshTriggerSubject.asObservable();

  // Autonomous server sync status (read-only; server syncs by itself)
  private syncStatusSubject = new BehaviorSubject<SyncStatus>({
    success: true,
    isSyncRunning: false,
    totalPending: 0,
    perServer: {},
    lastRunAt: null,
    lastCompleteAt: null,
    idle: true,
  });
  public syncStatus$ = this.syncStatusSubject.asObservable();
  private syncPollSub: Subscription | null = null;

  private http = inject(HttpClient);

  /**
   * Clears the current mailbox list and server context.
   * Use this when adding a new server or when no server is selected.
   */
  clearMailboxes() {
    this.mailboxesSubject.next([]);
    this.currentServerSubject.next(null);
  }

  // Shared state for compose (Forward/Reply) to avoid URL length issues
  private composeState: ComposeState | null = null;

  setComposeState(state: ComposeState) {
    this.composeState = state;
  }

  getComposeState(): ComposeState | null {
    const state = this.composeState;
    this.composeState = null; // Clear after retrieving
    return state;
  }

  // Delete an email completely from the server
  deleteEmail(server: string, emailId: string | number): Observable<ApiResponse> {
    const encodedServer = encodeURIComponent(server);
    return this.http.delete<ApiResponse>(
      `${environment.apiUrl}/api/client/${encodedServer}/emails/${emailId}`,
    );
  }

  // Mark an email as read/unread (local DB + IMAP \Seen)
  markEmailRead(
    server: string,
    emailId: string | number,
    isRead: boolean,
  ): Observable<ApiResponse> {
    const encodedServer = encodeURIComponent(server);
    return this.http.patch<ApiResponse>(
      `${environment.apiUrl}/api/client/${encodedServer}/emails/${emailId}/read`,
      { isRead },
    );
  }

  // Flag/unflag an email (local DB + IMAP \Flagged)
  markEmailFlagged(
    server: string,
    emailId: string | number,
    isFlagged: boolean,
  ): Observable<ApiResponse> {
    const encodedServer = encodeURIComponent(server);
    return this.http.patch<ApiResponse>(
      `${environment.apiUrl}/api/client/${encodedServer}/emails/${emailId}/flag`,
      { isFlagged },
    );
  }

  // Send email
  sendEmail(email: SendEmailRequest, attachments: File[] = []): Observable<SendEmailResponse> {
    const formData = new FormData();

    // Append simple fields
    if (email.to)
      formData.append(
        'to',
        Array.isArray(email.to) ? JSON.stringify(email.to) : String(email.to),
      );
    if (email.from) formData.append('from', email.from);
    if (email.subject) formData.append('subject', email.subject);
    if (email.content) formData.append('text', email.content);
    if (email.htmlContent) formData.append('html', email.htmlContent);
    if (email.originalText) formData.append('originalText', email.originalText);
    if (email.translationLanguage) formData.append('translationLanguage', email.translationLanguage);

    if (email.server) formData.append('server', email.server);
    if (email.cc) formData.append('cc', email.cc);
    if (email.bcc) formData.append('bcc', email.bcc);

    // Append attachments
    if (attachments && attachments.length > 0) {
      attachments.forEach((file) => {
        formData.append('attachments', file);
      });
    }

    return this.http.post<SendEmailResponse>(
      `${environment.apiUrl}/api/email/send`,
      formData,
    );
  }

  translateText(text: string, targetLanguages: string[]): Observable<{
    success: boolean;
    translations: { language: string; code: string; text: string }[];
  }> {
    return this.http.post<{
      success: boolean;
      translations: { language: string; code: string; text: string }[];
    }>(`${environment.apiUrl}/api/translate`, { text, targetLanguages });
  }

  // Get mailboxes from a specific server (from local DB)
  getMailboxes(server: string): Observable<MailboxResponse> {
    return this.http.get<MailboxResponse>(
      `${environment.apiUrl}/api/client/${encodeURIComponent(server)}/mailboxes`,
    );
  }

  // Fetch mailboxes directly from the original IMAP server (for config reload)
  fetchOriginalServerMailboxes(
    server: string,
  ): Observable<ReloadConfigResponse> {
    const params = new HttpParams().set('server', server);
    return this.http.get<ReloadConfigResponse>(
      `${environment.apiUrl}/api/download/list-mailboxes`,
      { params },
    );
  }

  // Client-side cache for loaded mailboxes to prevent re-parsing
  private emailCache = new Map<string, { count: number; total?: number; emails: Email[] }>();

  // Get emails from a specific mailbox
  getEmailsByMailbox(
    server: string,
    mailbox: string,
    forceRefresh: boolean = false,
    page: number = 1,
    limit: number = 50
  ): Observable<{ success: boolean; count: number; total?: number; emails: Email[] }> {
    const cacheKey = `${server}_${mailbox}_${page}_${limit}`;

    // Return cached version if it exists and forceRefresh is false
    if (!forceRefresh && this.emailCache.has(cacheKey)) {
      const cached = this.emailCache.get(cacheKey)!;
      return of({ success: true, count: cached.count, total: cached.total, emails: cached.emails });
    }

    const encodedServer = encodeURIComponent(server);
    const encodedMailbox = encodeURIComponent(mailbox);
    const params = new HttpParams().set('page', page.toString()).set('limit', limit.toString());

    return this.http
      .get<ServerEmailResponse>(
        `${environment.apiUrl}/api/client/${encodedServer}/emails/mailbox/${encodedMailbox}`,
        { params }
      )
      .pipe(
        map((response) => {
          const result = {
            success: response.success,
            count: response.count,
            total: response.total,
            emails: response.emails.map((email) =>
              this.mapServerEmailToEmail(email),
            ),
          };

          // Save to cache after parsing
          if (response.success) {
            this.emailCache.set(cacheKey, {
              count: result.count,
              total: result.total,
              emails: result.emails,
            });
          }

          return result;
        }),
      );
  }

  // Helper to map ServerEmail to Email interface
  private mapServerEmailToEmail(serverEmail: ServerEmail): Email {
    // Parse date safely (handle string timestamp like "1751827559000.0")
    let timestamp: Date;
    try {
      if (serverEmail.received_date) {
        // First try to parse as number (handle "123.0")
        const parsedNum = parseFloat(serverEmail.received_date);
        if (!isNaN(parsedNum)) {
          timestamp = new Date(parsedNum);
        } else {
          // Fallback to string parsing
          timestamp = new Date(serverEmail.received_date);
        }
      } else {
        timestamp = new Date();
      }

      // Check if date is valid
      if (isNaN(timestamp.getTime())) {
        timestamp = new Date(); // Fallback to current date if invalid
      }
    } catch (e) {
      timestamp = new Date(); // Fallback to current date on error
    }

    // Handle sender name with fallback
    const from = serverEmail.from_name
      ? `${serverEmail.from_name} <${serverEmail.from_address}>`
      : serverEmail.from_address || 'Unknown Sender';

    // Parse JSON arrays safely
    let to: EmailRecipient[] = [];
    try {
      to = JSON.parse(serverEmail.to_address || '[]');
    } catch (e) {
      to = [{ name: '', address: serverEmail.to_address }];
    }

    // Only real AI results are shown — never fabricate summaries/labels for
    // unanalyzed mails (the "Wird analysiert…" badge marks them instead).
    const analyzed = serverEmail.ai_analyzed === 1;
    const translated = serverEmail.ai_translated === 1;
    const hasLanguage = analyzed || translated;
    const rawContent = serverEmail.content || '(No text content available)';

    return {
      id: serverEmail.id.toString(),
      from: from,
      to: to, // Now correctly parsed as array
      subject: serverEmail.subject || '(No Subject)',
      content: rawContent,
      preview: this.buildPreview(rawContent),
      htmlContent: serverEmail['html_content'] || undefined,
      timestamp: timestamp,
      isRead: !!serverEmail.is_read, // Convert number to boolean
      isStarred: !!serverEmail.is_flagged, // Convert number to boolean
      mailserver: serverEmail.mailserver || undefined,
      labels: analyzed ? this.parseCategories(serverEmail.ai_categories) : [],
      summary: analyzed ? serverEmail.ai_summary || undefined : undefined,
      intention: analyzed ? serverEmail.ai_intention || undefined : undefined,
      actionRequired: analyzed && serverEmail.ai_action_required === 1,
      actionDescription: analyzed ? serverEmail.ai_action_description || undefined : undefined,
      languageCode: hasLanguage ? serverEmail.ai_language_code : undefined,
      languageName: hasLanguage ? serverEmail.ai_language_name : undefined,
      categories: analyzed ? this.parseCategories(serverEmail.ai_categories) : [],
      aiAnalyzed: analyzed,
      translatedContent: serverEmail.translated_content || undefined,
      translatedHtmlContent: serverEmail.translated_html_content || undefined,
      aiTranslated: translated,
      hasAttachments:
        serverEmail.has_attachments === 1 || serverEmail.attachment_count > 0,
      attachments: [], // Attachments would need separate handling if available in ServerEmail
      aiPriority: analyzed ? serverEmail.ai_priority : undefined,
    };
  }

  /** Builds a plain-text list snippet: strips HTML tags, collapses whitespace. */
  private buildPreview(content: string, maxLength = 160): string {
    const text = (content || '')
      .replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/\s+/g, ' ')
      .trim();
    return text.length > maxLength ? text.substring(0, maxLength).trimEnd() + '…' : text;
  }

  // Parse categories from JSON string or return default
  private parseCategories(catStr?: string): string[] {
    if (!catStr || catStr === 'null' || catStr.trim() === '') {
      return ['Keine Kategorie'];
    }
    try {
      const parsed = JSON.parse(catStr);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map(String).map((s) => s.trim());
      }
    } catch (e) {
      // Not valid JSON, clean up manually
      const cleaned = catStr.replace(/[\[\]"']/g, '').trim();
      if (cleaned) {
        return cleaned
          .split(',')
          .map((c) => c.trim())
          .filter((c) => c.length > 0);
      }
    }
    return ['Keine Kategorie'];
  }

  // ── Autonomous sync status (read-only) ──────────────────────────────

  getSyncStatus(): Observable<SyncStatus> {
    return this.http.get<SyncStatus>(`${environment.apiUrl}/api/sync/status`).pipe(
      tap((s) => this.syncStatusSubject.next(s)),
      catchError(() => of(this.syncStatusSubject.value)),
    );
  }

  startSyncStatusPolling(periodMs = 15000): void {
    if (this.syncPollSub) return;
    this.getSyncStatus().subscribe();
    this.syncPollSub = interval(periodMs)
      .pipe(switchMap(() => this.getSyncStatus()))
      .subscribe();
  }

  refreshSyncStatus(): void {
    this.getSyncStatus().subscribe();
  }

  // Get attachments for an email
  getAttachments(
    server: string,
    emailId: string,
  ): Observable<{ success: boolean; attachments: ServerAttachment[] }> {
    const encodedServer = encodeURIComponent(server);
    return this.http.get<{ success: boolean; attachments: ServerAttachment[] }>(
      `${environment.apiUrl}/api/client/${encodedServer}/emails/${emailId}/attachments`,
    );
  }

  // Download attachment content
  downloadAttachment(server: string, attachmentId: string): Observable<Blob> {
    const encodedServer = encodeURIComponent(server);
    return this.http.get(
      `${environment.apiUrl}/api/client/${encodedServer}/attachments/${attachmentId}/download`,
      {
        responseType: 'blob',
      },
    );
  }

  // ── AI features ───────────────────────────────────────────────────────────

  // Generate 2–3 AI reply suggestions for an email
  getSmartReplies(
    server: string,
    emailId: string | number,
  ): Observable<{ success: boolean; replies: string[] }> {
    const encodedServer = encodeURIComponent(server);
    return this.http.get<{ success: boolean; replies: string[] }>(
      `${environment.apiUrl}/api/client/${encodedServer}/emails/${emailId}/smart-replies`,
    );
  }

  // Translate an email on demand and persist it next to the original
  translateEmail(
    server: string,
    emailId: string | number,
  ): Observable<TranslateEmailResponse> {
    const encodedServer = encodeURIComponent(server);
    return this.http.post<TranslateEmailResponse>(
      `${environment.apiUrl}/api/client/${encodedServer}/emails/${emailId}/translate`,
      {},
    );
  }

  // Get (or lazily generate) the AI summary of an attachment
  getAttachmentSummary(
    server: string,
    attachmentId: string | number,
  ): Observable<AttachmentSummaryResponse> {
    const encodedServer = encodeURIComponent(server);
    return this.http.get<AttachmentSummaryResponse>(
      `${environment.apiUrl}/api/client/${encodedServer}/attachments/${attachmentId}/summary`,
    );
  }

  // Get the OCR text of a scanned attachment (generates it first if needed)
  getAttachmentOcr(
    server: string,
    attachmentId: string | number,
  ): Observable<AttachmentOcrResponse> {
    const encodedServer = encodeURIComponent(server);
    return this.http.get<AttachmentOcrResponse>(
      `${environment.apiUrl}/api/client/${encodedServer}/attachments/${attachmentId}/ocr`,
    );
  }

  // Download the searchable sandwich PDF of a scanned attachment
  downloadOcrPdf(server: string, attachmentId: string | number): Observable<Blob> {
    const encodedServer = encodeURIComponent(server);
    return this.http.get(
      `${environment.apiUrl}/api/client/${encodedServer}/attachments/${attachmentId}/ocr-pdf`,
      {
        responseType: 'blob',
      },
    );
  }

  // ── Search ────────────────────────────────────────────────────────────────

  // Full-text search over a server's emails (optionally restricted to a mailbox)
  searchEmails(
    server: string,
    query: string,
    mailbox?: string,
    page: number = 1,
    limit: number = 50,
  ): Observable<{ success: boolean; count: number; total: number; query: string; emails: Email[] }> {
    const encodedServer = encodeURIComponent(server);
    let params = new HttpParams()
      .set('q', query)
      .set('page', page.toString())
      .set('limit', limit.toString());
    if (mailbox) {
      params = params.set('mailbox', mailbox);
    }
    return this.http
      .get<ServerEmailResponse & { query: string }>(
        `${environment.apiUrl}/api/client/${encodedServer}/emails/search`,
        { params },
      )
      .pipe(
        map((response) => ({
          success: response.success,
          count: response.count,
          total: response.total ?? response.count,
          query: response.query,
          emails: response.emails.map((email) => this.mapServerEmailToEmail(email)),
        })),
      );
  }

  // Move an email to another mailbox (IMAP move + local DB update)
  moveEmail(server: string, emailId: string | number, targetMailbox: string): Observable<ApiResponse> {
    const encodedServer = encodeURIComponent(server);
    return this.http.post<ApiResponse>(
      `${environment.apiUrl}/api/client/${encodedServer}/emails/${emailId}/move`,
      { targetMailbox },
    );
  }

  // ── Drafts ────────────────────────────────────────────────────────────────

  getDrafts(server: string): Observable<{ success: boolean; count: number; drafts: Draft[] }> {
    const encodedServer = encodeURIComponent(server);
    return this.http.get<{ success: boolean; count: number; drafts: Draft[] }>(
      `${environment.apiUrl}/api/client/${encodedServer}/drafts`,
    );
  }

  getDraft(server: string, draftId: number): Observable<{ success: boolean; draft: Draft }> {
    const encodedServer = encodeURIComponent(server);
    return this.http.get<{ success: boolean; draft: Draft }>(
      `${environment.apiUrl}/api/client/${encodedServer}/drafts/${draftId}`,
    );
  }

  createDraft(
    server: string,
    data: { to?: string; cc?: string; bcc?: string; subject?: string; content?: string; htmlContent?: string },
  ): Observable<{ success: boolean; message?: string; draftId: number }> {
    const encodedServer = encodeURIComponent(server);
    return this.http.post<{ success: boolean; message?: string; draftId: number }>(
      `${environment.apiUrl}/api/client/${encodedServer}/drafts`,
      data,
    );
  }

  updateDraft(
    server: string,
    draftId: number,
    data: { to?: string; cc?: string; bcc?: string; subject?: string; content?: string; htmlContent?: string },
  ): Observable<{ success: boolean; message?: string }> {
    const encodedServer = encodeURIComponent(server);
    return this.http.put<{ success: boolean; message?: string }>(
      `${environment.apiUrl}/api/client/${encodedServer}/drafts/${draftId}`,
      data,
    );
  }

  deleteDraft(server: string, draftId: number): Observable<ApiResponse> {
    const encodedServer = encodeURIComponent(server);
    return this.http.delete<ApiResponse>(
      `${environment.apiUrl}/api/client/${encodedServer}/drafts/${draftId}`,
    );
  }

  /**
   * Helper to sort mailboxes with INBOX at the top
   */
  private sortMailboxes(mailboxes: string[]): string[] {
    if (!mailboxes || mailboxes.length === 0) return [];

    // Create a copy and sort alphabetically first
    const sorted = [...mailboxes].sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: 'base' }),
    );

    // Find INBOX (exact or case-insensitive)
    const inboxIndex = sorted.findIndex((m) => m.toUpperCase() === 'INBOX');

    if (inboxIndex > -1) {
      const [inbox] = sorted.splice(inboxIndex, 1);
      return [inbox, ...sorted];
    }

    return sorted;
  }

  /**
   * Initialize app data by loading mailboxes from the given server
   */
  initializeWithServer(serverName: string): Observable<MailboxResponse> {
    this.currentServerSubject.next(serverName);
    return this.getMailboxes(serverName).pipe(
      tap((response) => {
        if (response.success && response.mailboxes) {
          const sortedMailboxes = this.sortMailboxes(response.mailboxes);
          this.mailboxesSubject.next(sortedMailboxes);

          // Also update the server-specific map
          const currentMap = this.serverMailboxesSubject.value;
          this.serverMailboxesSubject.next({
            ...currentMap,
            [serverName]: sortedMailboxes,
          });
        }
      }),
    );
  }

  /**
   * Load mailboxes for a specific server without setting current context
   */
  loadMailboxesForServer(serverName: string): Observable<MailboxResponse> {
    return this.getMailboxes(serverName).pipe(
      tap((response) => {
        if (response.success && response.mailboxes) {
          const sortedMailboxes = this.sortMailboxes(response.mailboxes);

          const currentMap = this.serverMailboxesSubject.value;
          this.serverMailboxesSubject.next({
            ...currentMap,
            [serverName]: sortedMailboxes,
          });
        } else {
          console.warn(
            `Failed or empty mailboxes for server ${serverName}`,
            response,
          );
        }
      }),
    );
  }

  /**
   * Get current mailboxes
   */
  getMailboxesList(): string[] {
    return this.mailboxesSubject.value;
  }

  /**
   * Get current server name
   */
  getCurrentServer(): string | null {
    return this.currentServerSubject.value;
  }

  // ── Fresh arrivals per server ("Neu-Punkt") ──────────────────────────
  // Wird per Socket-Event gesetzt, beim Öffnen des Servers gelöscht.
  // Reiner Frontend-State (nach Reload weg, kein Backend nötig).
  private newArrivalsSubject = new BehaviorSubject<Record<string, number>>({});
  public newArrivals$ = this.newArrivalsSubject.asObservable();

  markNewArrivals(server: string, count: number): void {
    const current = { ...this.newArrivalsSubject.value };
    current[server] = (current[server] || 0) + (count || 1);
    this.newArrivalsSubject.next(current);
  }

  clearNewArrivals(server: string): void {
    const current = { ...this.newArrivalsSubject.value };
    if (current[server]) {
      delete current[server];
      this.newArrivalsSubject.next(current);
    }
  }

  /**
   * Patch a single cached email's fields without a full reload (e.g. read/flag changes).
   */
  patchCachedEmail(emailId: string, changes: Partial<Email>): void {
    for (const value of this.emailCache.values()) {
      const idx = value.emails.findIndex((e) => e.id === emailId);
      if (idx > -1) {
        value.emails[idx] = { ...value.emails[idx], ...changes };
      }
    }
  }

  /**
   * Triggers a refresh across the application
   */
  triggerRefresh() {
    this.emailCache.clear();
    this.refreshSyncStatus();
    this.refreshTriggerSubject.next();
  }

  ngOnDestroy(): void {
    this.syncPollSub?.unsubscribe();
    this.syncPollSub = null;
  }

}
