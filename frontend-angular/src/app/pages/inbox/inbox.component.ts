import { CommonModule } from '@angular/common';
import { HttpClientModule } from '@angular/common/http';
import {
    AfterViewInit,
    Component,
    ElementRef,
    HostListener,
    inject,
    OnDestroy,
    OnInit,
    ViewChild,
    ChangeDetectionStrategy,
    ChangeDetectorRef,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { NzAlertModule } from 'ng-zorro-antd/alert';
import { NzBadgeModule } from 'ng-zorro-antd/badge';
import { NzButtonModule } from 'ng-zorro-antd/button';
import { NzCheckboxModule } from 'ng-zorro-antd/checkbox';
import { NzCollapseModule } from 'ng-zorro-antd/collapse';
import { NzDropdownModule } from 'ng-zorro-antd/dropdown';
import { NzEmptyModule } from 'ng-zorro-antd/empty';
import { NzIconModule } from 'ng-zorro-antd/icon';
import { NzInputModule } from 'ng-zorro-antd/input';
import { NzLayoutModule } from 'ng-zorro-antd/layout';
import { NzListModule } from 'ng-zorro-antd/list';
import { NzMessageService } from 'ng-zorro-antd/message';
import { NzModalModule, NzModalService } from 'ng-zorro-antd/modal';
import { NzPaginationModule } from 'ng-zorro-antd/pagination';
import { NzSelectModule } from 'ng-zorro-antd/select';
import { NzSkeletonModule } from 'ng-zorro-antd/skeleton';
import { NzSpinModule } from 'ng-zorro-antd/spin';
import { NzSplitterModule } from 'ng-zorro-antd/splitter';
import { NzTagModule } from 'ng-zorro-antd/tag';
import { NzTooltipModule } from 'ng-zorro-antd/tooltip';
import { combineLatest, forkJoin, skip, Subscription } from 'rxjs';
import { Attachment, ComposeState, Draft, Email, EmailRecipient } from '../../interfaces/email.interface';
import { EmailFormatPipe } from '../../pipes/email-format.pipe';
import { HighlightPipe } from '../../pipes/highlight.pipe';
import { EmailService } from '../../services/email.service';
import { SocketNotificationService } from '../../services/socket-notification.service';
import { ListDensity, ThemeService } from '../../services/theme.service';
import { SafeEmailContentComponent } from '../../shared/safe-email-content/safe-email-content.component';
import { ComposeComponent } from '../compose/compose.component'; // Import ComposeComponent

export type QuickFilter = 'all' | 'unread' | 'starred' | 'action' | 'attachments';
export type SortMode = 'newest' | 'oldest' | 'priority';
export type SearchScope = 'mailbox' | 'server';

export interface EmailGroup {
  label: string;
  emails: Email[];
}

const SPLITTER_STORAGE_KEY = 'mail_explorer_splitter_width';

@Component({
  selector: 'app-inbox',
  standalone: true,
  imports: [
    CommonModule,
    HttpClientModule,
    FormsModule,
    NzIconModule,
    NzInputModule,
    NzButtonModule,
    NzCheckboxModule,
    NzPaginationModule,
    NzSelectModule,
    NzDropdownModule,
    NzLayoutModule,
    NzListModule,
    NzBadgeModule,
    NzAlertModule,
    NzCollapseModule,
    NzEmptyModule,
    NzSkeletonModule,
    NzSpinModule,
    NzSplitterModule,
    NzTooltipModule,
    NzModalModule,
    NzTagModule,
    EmailFormatPipe,
    HighlightPipe,
    ComposeComponent, // Add to imports
    SafeEmailContentComponent,
  ],
  providers: [NzMessageService, NzModalService],
  templateUrl: './inbox.component.html',
  styleUrl: './inbox.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class InboxComponent implements OnInit, AfterViewInit, OnDestroy {
  emails: Email[] = []; // Sliced array for the current page
  currentPage = 1;
  pageSize = 20;
  total = 0;
  loading = true;
  selectedEmails: Set<string> = new Set();
  processingBulkAction = false;
  windowWidth: number = window.innerWidth;
  activeFilter: QuickFilter = 'all';
  sortMode: SortMode = 'newest';
  searchScope: SearchScope = 'mailbox';
  density: ListDensity = 'comfortable';
  splitterListSize: number = this.readSplitterSize();
  aiPanelExpanded = false;
  isSourceModalVisible = false;
  isShortcutsModalVisible = false;
  hasMore = true;
  readonly skeletonItems = [1, 2, 3, 4, 5, 6];

  @ViewChild('searchInput') searchInputRef?: ElementRef<HTMLInputElement>;

  private listScrollEl: ElementRef<HTMLElement> | null = null;
  @ViewChild('listScroll')
  set listScroll(el: ElementRef<HTMLElement> | undefined) {
    this.listScrollEl = el || null;
    if (this.scrollObserverEl) {
      this.setupIntersectionObserver();
    }
  }

  private scrollObserverEl: ElementRef<HTMLElement> | null = null;
  @ViewChild('scrollObserver')
  set scrollObserver(el: ElementRef<HTMLElement> | undefined) {
    this.scrollObserverEl = el || null;
    if (this.scrollObserverEl) {
      this.setupIntersectionObserver();
    }
  }
  private intersectionObserver: IntersectionObserver | null = null;

  // AI Translation State
  showTranslation = false;
  /** Email ID whose on-demand translation is currently running. */
  translatingEmailId: string | null = null;
  translateError: string | null = null;

  pageTitle = 'Inbox';
  mailboxType = 'inbox';
  currentServer: string | null = null;
  currentMailbox: string | null = null;

  // Mailboxes of the current server (for the move dropdown)
  availableMailboxes: string[] = [];

  // Search state
  searchQuery = '';
  isSearchMode = false;
  private searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  // AI features
  smartReplies: string[] | null = null;
  loadingSmartReplies = false;
  attachmentSummaries: Record<string, string> = {};
  loadingSummaryIds = new Set<string>();
  attachmentSources: Record<string, 'text' | 'ocr'> = {};
  attachmentOcrAvailable: Record<string, boolean> = {};
  attachmentOcrTexts: Record<string, string> = {};
  loadingOcrIds = new Set<string>();
  ocrTextVisible = new Set<string>();

  // Compose Modal State
  isComposeVisible = false;
  composeData: ComposeState | null = null;

  private refreshSubscription: Subscription | null = null;
  private densitySubscription: Subscription | null = null;
  /** Set to true when a socket refresh arrives before the mailbox context is ready. */
  private pendingRefresh = false;

  private emailService = inject(EmailService);
  private socketNotificationService = inject(SocketNotificationService);
  private themeService = inject(ThemeService);
  syncStatus$ = this.emailService.syncStatus$;
  socketConnected$ = this.socketNotificationService.connected$;
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private msg = inject(NzMessageService);
  private modal = inject(NzModalService);
  private cdr = inject(ChangeDetectorRef);

  constructor() {
    this.density = this.themeService.getDensity();
  }

  @HostListener('window:resize')
  onResize() {
    this.windowWidth = window.innerWidth;
    this.cdr.markForCheck();
  }

  @HostListener('window:keydown', ['$event'])
  onKeyDown(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    const isTyping =
      !!target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable);

    if (event.key === 'Escape') {
      if (this.isShortcutsModalVisible) {
        this.isShortcutsModalVisible = false;
        this.cdr.markForCheck();
      } else if (this.isSourceModalVisible) {
        this.closeSourceModal();
      } else if (this.isComposeVisible) {
        this.closeComposeModal();
      } else if (this.selectedEmails.size > 0) {
        this.clearSelection();
      } else if (this.selectedEmail) {
        this.unselectEmail();
      }
      return;
    }

    if (isTyping || event.metaKey || event.ctrlKey || event.altKey || this.isComposeVisible) {
      return;
    }

    switch (event.key) {
      case 'ArrowDown':
      case 'j':
        event.preventDefault();
        this.selectRelativeEmail(1);
        break;
      case 'ArrowUp':
      case 'k':
        event.preventDefault();
        this.selectRelativeEmail(-1);
        break;
      case '/':
        event.preventDefault();
        this.searchInputRef?.nativeElement.focus();
        break;
      case 'c':
        if (this.currentServer) {
          event.preventDefault();
          this.router.navigate(['/email', this.currentServer, 'compose']);
        }
        break;
      case 'r':
        if (this.selectedEmail) {
          event.preventDefault();
          this.replyToEmail();
        }
        break;
      case 'f':
        if (this.selectedEmail) {
          event.preventDefault();
          this.forwardEmail();
        }
        break;
      case 's':
        if (this.selectedEmail) {
          event.preventDefault();
          this.toggleStar(this.selectedEmail);
        }
        break;
      case 'u':
        if (this.selectedEmail) {
          event.preventDefault();
          this.toggleReadState(this.selectedEmail);
        }
        break;
      case 'Delete':
      case 'Backspace':
        if (this.selectedEmail) {
          event.preventDefault();
          this.deleteCurrentEmail();
        }
        break;
      case '?':
        event.preventDefault();
        this.isShortcutsModalVisible = !this.isShortcutsModalVisible;
        this.cdr.markForCheck();
        break;
    }
  }

  private selectRelativeEmail(delta: number): void {
    const list = this.filteredEmails;
    if (list.length === 0) return;
    if (!this.selectedEmail) {
      this.selectEmail(delta > 0 ? list[0] : list[list.length - 1]);
      return;
    }
    const idx = list.findIndex((e) => e.id === this.selectedEmail?.id);
    const nextIdx = Math.max(0, Math.min(list.length - 1, idx + delta));
    if (nextIdx !== idx) {
      this.selectEmail(list[nextIdx]);
    }
  }

  ngAfterViewInit() {
    this.setupIntersectionObserver();
  }

  ngOnDestroy() {
    if (this.intersectionObserver) {
      this.intersectionObserver.disconnect();
    }
    if (this.refreshSubscription) {
      this.refreshSubscription.unsubscribe();
    }
    if (this.densitySubscription) {
      this.densitySubscription.unsubscribe();
    }
  }

  private setupIntersectionObserver() {
    if (this.intersectionObserver) {
      this.intersectionObserver.disconnect();
    }
    const options: IntersectionObserverInit = {
      root: this.listScrollEl?.nativeElement ?? null,
      rootMargin: '400px', // Erhöht, damit das Laden früher startet (ca. 4-5 E-Mails vorher)
      threshold: 0,
    };

    this.intersectionObserver = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting && !this.loading) {
          this.loadMoreEmails();
        }
      });
    }, options);

    if (this.scrollObserverEl && this.scrollObserverEl.nativeElement) {
      this.intersectionObserver.observe(this.scrollObserverEl.nativeElement);
    }
  }

  onListScroll(event: Event): void {
    if (this.loading || this.isSearchMode || !this.hasMore) return;
    const el = event.target as HTMLElement | null;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight <= 400) {
      this.loadMoreEmails();
    }
  }

  private checkScrollFill(): void {
    if (typeof requestAnimationFrame === 'undefined') return;
    requestAnimationFrame(() => {
      if (this.loading || this.isSearchMode || !this.hasMore) return;
      if (this.emails.length >= this.total) return;
      const el = this.listScrollEl?.nativeElement;
      if (!el) return;
      if (el.scrollHeight - el.scrollTop - el.clientHeight <= 400) {
        this.loadMoreEmails();
      }
    });
  }

  ngOnInit() {
    this.densitySubscription = this.themeService.density$.subscribe((d) => {
      this.density = d;
      this.cdr.markForCheck();
    });

    // Subscribe to refresh trigger from Socket.io (new-emails event)
    // skip(1): BehaviorSubject emits immediately on subscribe with undefined – we ignore that initial value
    this.refreshSubscription = this.emailService.refreshTrigger$.pipe(skip(1)).subscribe(
      () => {
        if (this.currentServer && this.currentMailbox) {
          // Im Suchmodus die Suche neu ausführen statt der Mailboxliste,
          // sonst werden Suchergebnisse durch die INBOX-Liste ersetzt.
          if (this.isSearchMode && this.searchQuery.trim()) {
            this.performSearch();
          } else {
            this.loadEmails(true);
          }
        } else {
          // Context not ready yet – remember the refresh and apply it once emails are loaded
          this.pendingRefresh = true;
        }
        this.cdr.markForCheck();
      },
    );

    // Track mailboxes of the current server for the "move" dropdown
    this.emailService.serverMailboxes$.subscribe((map) => {
      if (this.currentServer && map[this.currentServer]) {
        this.availableMailboxes = map[this.currentServer].filter(
          (m) => m !== this.currentMailbox,
        );
        this.cdr.markForCheck();
      }
    });

    combineLatest([
      this.route.paramMap,
      this.route.queryParamMap,
      this.route.url,
    ]).subscribe(([params, queryParams, urlSegments]) => {
      const serverId = params.get('serverId');
      const paramMailbox = params.get('mailbox');
      const queryMailbox = queryParams.get('m');

      // Use param or query param for mailbox name
      const mailbox = paramMailbox || queryMailbox;

      if (serverId) {
        this.currentServer = serverId;
        // Server geöffnet → Neu-Punkt löschen
        this.emailService.clearNewArrivals(serverId);
      }

      // If we have a specific mailbox (from URL or Query), use it
      if (mailbox && serverId) {
        this.pageTitle = mailbox;
        this.mailboxType = mailbox;
        this.currentMailbox = mailbox;

        this.selectedEmail = null; // Clear selection on mailbox change

        // Mailbox/Server gewechselt: Suchmodus und Schnellfilter zurücksetzen
        this.searchQuery = '';
        this.isSearchMode = false;
        this.activeFilter = 'all';

        // If a socket refresh arrived before context was ready, force a cache-bypass load
        const force = this.pendingRefresh;
        this.pendingRefresh = false;
        this.loadEmails(force);
      } else {
    // Fallback for routes without explicit mailbox param (/sent, /drafts, ...).
    // NOTE: These views use lazy child routes with empty path, so the local
    // ActivatedRoute has NO url segments — derive the folder context from
    // the global router URL instead.
    const cleanUrl = this.router.url.split('?')[0]; // e.g. "/email/gmail/sent"
        const parts = cleanUrl.split('/').filter(Boolean);
        const path = parts.length > 0 ? parts[parts.length - 1] : 'inbox';

        // Also ensure currentMailbox is reset if switching to "virtual" folders like 'inbox' relying on legacy API
        // But wait: setMailboxContext sets mailboxType.
        this.currentMailbox = null;

        this.setMailboxContext(path);
      }
      this.cdr.markForCheck();
    });
  }

  setMailboxContext(type: string) {
    this.mailboxType = type;
    this.selectedEmail = null; // Clear selection on folder change

    switch (type) {
      case 'sent':
        this.pageTitle = 'Gesendet';
        break;
      case 'drafts':
        this.pageTitle = 'Entwürfe';
        break;
      case 'trash':
        this.pageTitle = 'Papierkorb';
        break;
      case 'spam':
        this.pageTitle = 'Spam';
        break;
      case 'starred':
        this.pageTitle = 'Mit Stern';
        break;
      default:
        this.pageTitle = 'Posteingang';
        this.mailboxType = 'inbox';
    }

    this.loadEmails();
  }

  loadEmails(forceRefresh: boolean = false) {
    this.loading = true;
    this.hasMore = true;
    this.selectedEmails.clear();
    this.currentPage = 1; // Reset to first page
    this.emails = []; // Clear current view

    // Drafts are stored locally per server, not inside IMAP mailboxes
    if (this.mailboxType === 'drafts') {
      this.loadDrafts();
      return;
    }

    // If we have server and mailbox from route params, use the new API
    if (this.currentServer && this.currentMailbox) {
      this.emailService
        .getEmailsByMailbox(
          this.currentServer,
          this.currentMailbox,
          forceRefresh,
          this.currentPage,
          this.pageSize
        )
        .subscribe({
          next: (response) => {
            this.emails = response.emails;
            this.total = response.total ?? response.count;
            this.hasMore = this.emails.length < this.total && response.emails.length > 0;
            this.loading = false;
            this.cdr.markForCheck();
            this.checkScrollFill();
          },
          error: (error) => {
            console.error('Error loading emails:', error);
            this.emails = [];
            this.total = 0;
            this.hasMore = false;
            this.loading = false;
            this.cdr.markForCheck();
          },
        });
      return;
    }

    // No server/mailbox context: clear view
    this.loading = false;
    this.hasMore = false;
    this.emails = [];
    this.total = 0;
    this.cdr.markForCheck();
  }

  loadMoreEmails() {
    if (this.loading || !this.hasMore) return;
    // Im Suchmodus kein Nachladen der Mailbox-Seiten (würde Treffer verfälschen)
    if (this.isSearchMode) return;
    if (this.emails.length >= this.total) {
      this.hasMore = false;
      return;
    }

    if (!this.currentServer || !this.currentMailbox) return;

    this.loading = true;
    this.currentPage++;
    this.cdr.markForCheck();

    this.emailService
        .getEmailsByMailbox(
          this.currentServer,
          this.currentMailbox,
          false,
          this.currentPage,
          this.pageSize
        )
        .subscribe({
          next: (response) => {
            if (response.emails.length === 0) {
              this.hasMore = false;
            } else {
              const existingIds = new Set(this.emails.map((e) => e.id));
              const fresh = response.emails.filter((e) => !existingIds.has(e.id));
              this.emails = [...this.emails, ...fresh];
              this.total = response.total ?? this.total;
              this.hasMore = this.emails.length < this.total && fresh.length > 0;
            }
            this.loading = false;
            this.cdr.markForCheck();
            this.checkScrollFill();
          },
          error: (error) => {
            console.error('Error loading more emails:', error);
            this.currentPage = Math.max(1, this.currentPage - 1);
            this.loading = false;
            this.cdr.markForCheck();
          },
        });
  }

  // Handle page changes from the template pagination control (kept for fallback)
  onPageIndexChange(pageIndex: number) {
    this.currentPage = pageIndex;
    this.loadMoreEmails(); // For fallback API
  }

  onRefresh(): void {
    // Autonomous server mode: read-only reload from DB, never triggers IMAP download.
    // Im Suchmodus die Suche wiederholen, sonst die Mailboxliste laden.
    if (this.isSearchMode && this.searchQuery.trim()) {
      this.performSearch();
    } else {
      this.loadEmails(true);
    }
  }

  unselectEmail() {
    this.selectedEmail = null;
    this.cdr.markForCheck();
  }

  // ── Drafts ────────────────────────────────────────────────────────────────

  private loadDrafts() {
    if (!this.currentServer) {
      this.loading = false;
      this.emails = [];
      this.total = 0;
      this.cdr.markForCheck();
      return;
    }

    this.emailService.getDrafts(this.currentServer).subscribe({
      next: (res) => {
        this.emails = (res.drafts || []).map((d) => this.mapDraftToEmail(d));
        this.total = this.emails.length;
        this.loading = false;
        this.cdr.markForCheck();
      },
      error: (err) => {
        console.error('Error loading drafts:', err);
        this.loading = false;
        this.msg.error('Entwürfe konnten nicht geladen werden');
        this.cdr.markForCheck();
      },
    });
  }

  private mapDraftToEmail(d: Draft): Email {
    const plainContent = (d.content || '')
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return {
      id: `draft-${d.id}`,
      from: d.to_address ? `An: ${d.to_address}` : '(Kein Empfänger)',
      to: d.to_address ? [d.to_address] : [],
      subject: d.subject || '(Kein Betreff)',
      content: plainContent || 'Vorschau nicht verfügbar',
      preview: (plainContent || '').substring(0, 160),
      htmlContent: d.html_content || undefined,
      timestamp: new Date(d.updated_at || Date.now()),
      isRead: true,
      isStarred: false,
      labels: ['Entwurf'],
      hasAttachments: false,
    } as Email;
  }

  private openDraft(draftId: number) {
    if (!this.currentServer) return;

    this.emailService.getDraft(this.currentServer, draftId).subscribe({
      next: (res) => {
        const d = res.draft;
        this.composeData = {
          draftId,
          to: d.to_address || '',
          subject: d.subject || '',
          content: d.content || '',
          htmlContent: d.html_content || d.content || '',
        };
        this.isComposeVisible = true;
        this.cdr.markForCheck();
      },
      error: (err) => {
        console.error('Error loading draft:', err);
        this.msg.error('Entwurf konnte nicht geöffnet werden');
      },
    });
  }

  // ── Move ──────────────────────────────────────────────────────────────────

  moveSelectedToMailbox(targetMailbox: string) {
    if (!this.selectedEmail || !this.currentServer) return;
    if (this.selectedEmail.id.startsWith('draft-')) return;

    const emailId = this.selectedEmail.id;
    this.emailService.moveEmail(this.currentServer, emailId, targetMailbox).subscribe({
      next: () => {
        this.msg.success(`E-Mail wurde nach "${targetMailbox}" verschoben`);
        this.emails = this.emails.filter((e) => e.id !== emailId);
        this.total = Math.max(0, this.total - 1);
        this.unselectEmail();
        // Keep the shared cache in sync so the target mailbox shows the email
        this.emailService.triggerRefresh();
        this.cdr.markForCheck();
      },
      error: (err) => {
        console.error('Error moving email:', err);
        this.msg.error('E-Mail konnte nicht verschoben werden');
      },
    });
  }

  // ── Search ────────────────────────────────────────────────────────────────

  onSearchInput(value: string) {
    this.searchQuery = value;
    if (this.searchDebounceTimer) {
      clearTimeout(this.searchDebounceTimer);
    }
    this.searchDebounceTimer = setTimeout(() => this.performSearch(), 350);
  }

  performSearch() {
    const query = this.searchQuery.trim();

    if (!query) {
      this.clearSearch();
      return;
    }
    if (!this.currentServer) return;

    this.loading = true;
    this.selectedEmail = null;

    this.emailService
      .searchEmails(
        this.currentServer,
        query,
        this.searchScope === 'mailbox' ? (this.currentMailbox ?? undefined) : undefined
      )
      .subscribe({
        next: (res) => {
          this.emails = res.emails;
          this.total = res.total;
          this.isSearchMode = true;
          this.loading = false;
          this.cdr.markForCheck();
        },
        error: (err) => {
          console.error('Error searching emails:', err);
          this.loading = false;
          this.msg.error('Suche fehlgeschlagen');
          this.cdr.markForCheck();
        },
      });
  }

  clearSearch() {
    if (this.searchDebounceTimer) {
      clearTimeout(this.searchDebounceTimer);
      this.searchDebounceTimer = null;
    }
    if (!this.isSearchMode && !this.searchQuery) return;
    this.searchQuery = '';
    this.isSearchMode = false;
    this.loadEmails(true);
  }

  onPageChange(page: number) {
    if (this.currentPage !== page) {
      this.currentPage = page;
      this.loadEmails();
    }
  }

  setQuickFilter(filter: QuickFilter): void {
    this.activeFilter = filter;
    this.cdr.markForCheck();
    this.checkScrollFill();
  }

  setSortMode(mode: SortMode): void {
    this.sortMode = mode;
    this.cdr.markForCheck();
  }

  setSearchScope(scope: SearchScope): void {
    if (this.searchScope === scope) return;
    this.searchScope = scope;
    if (this.searchQuery.trim()) {
      this.performSearch();
    } else {
      this.cdr.markForCheck();
    }
  }

  toggleDensity(): void {
    this.themeService.toggleDensity();
  }

  toggleAiPanel(): void {
    this.aiPanelExpanded = !this.aiPanelExpanded;
    this.cdr.markForCheck();
  }

  onSplitterResizeEnd(sizes: number[]): void {
    if (Array.isArray(sizes) && sizes.length > 0 && sizes[0] >= 260) {
      const width = Math.round(sizes[0]);
      this.splitterListSize = width;
      try {
        localStorage.setItem(SPLITTER_STORAGE_KEY, String(width));
      } catch {
        // ignore storage errors
      }
    }
  }

  private readSplitterSize(): number {
    try {
      const raw = localStorage.getItem(SPLITTER_STORAGE_KEY);
      const parsed = raw ? Number(raw) : NaN;
      if (!isNaN(parsed) && parsed >= 280 && parsed <= 720) {
        return parsed;
      }
    } catch {
      // ignore
    }
    return 390;
  }

  private priorityRank(priority?: string): number {
    switch ((priority || '').toLowerCase()) {
      case 'hoch':
        return 3;
      case 'normal':
        return 2;
      case 'niedrig':
        return 1;
      default:
        return 0;
    }
  }

  get filteredEmails(): Email[] {
    let list: Email[];
    switch (this.activeFilter) {
      case 'unread':
        list = this.emails.filter((e) => !e.isRead);
        break;
      case 'starred':
        list = this.emails.filter((e) => e.isStarred);
        break;
      case 'action':
        list = this.emails.filter((e) => !!e.actionRequired);
        break;
      case 'attachments':
        list = this.emails.filter((e) => e.hasAttachments);
        break;
      default:
        list = this.emails;
    }

    if (this.sortMode === 'oldest') {
      return [...list].sort(
        (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
      );
    }
    if (this.sortMode === 'priority') {
      return [...list].sort((a, b) => {
        const actionDiff = Number(!!b.actionRequired) - Number(!!a.actionRequired);
        if (actionDiff !== 0) return actionDiff;
        const prioDiff = this.priorityRank(b.aiPriority) - this.priorityRank(a.aiPriority);
        if (prioDiff !== 0) return prioDiff;
        return new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime();
      });
    }
    return list;
  }

  get groupedEmails(): EmailGroup[] {
    const list = this.filteredEmails;
    if (list.length === 0) return [];
    if (this.sortMode === 'priority') {
      return [{ label: 'Nach Priorität sortiert', emails: list }];
    }

    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startOfYesterday = startOfToday - 86400000;
    const startOfWeek = startOfToday - 6 * 86400000;

    const groups = new Map<string, Email[]>();
    for (const email of list) {
      const ts = new Date(email.timestamp).getTime();
      let label = 'Älter';
      if (ts >= startOfToday) label = 'Heute';
      else if (ts >= startOfYesterday) label = 'Gestern';
      else if (ts >= startOfWeek) label = 'Diese Woche';

      if (!groups.has(label)) {
        groups.set(label, []);
      }
      groups.get(label)!.push(email);
    }

    return Array.from(groups.entries()).map(([label, emails]) => ({ label, emails }));
  }

  get unreadCount(): number {
    return this.emails.filter((e) => !e.isRead).length;
  }

  get actionCount(): number {
    return this.emails.filter((e) => !!e.actionRequired).length;
  }

  get isAllSelected(): boolean {
    const list = this.filteredEmails;
    return list.length > 0 && list.every((e) => this.selectedEmails.has(e.id));
  }

  get isIndeterminate(): boolean {
    const list = this.filteredEmails;
    const selectedInView = list.filter((e) => this.selectedEmails.has(e.id)).length;
    return selectedInView > 0 && selectedInView < list.length;
  }

  toggleSelectEmail(emailId: string, event?: Event | boolean): void {
    if (event && typeof event === 'object' && 'stopPropagation' in event) {
      event.stopPropagation();
    }
    if (this.selectedEmails.has(emailId)) {
      this.selectedEmails.delete(emailId);
    } else {
      this.selectedEmails.add(emailId);
    }
    this.cdr.markForCheck();
  }

  /**
   * Toggle the read state of an email with optimistic UI update.
   * Works for both the list and the detail view.
   */
  toggleReadState(email: Email, event?: Event): void {
    event?.stopPropagation();
    this.setEmailReadState(email, !email.isRead);
  }

  private setEmailReadState(email: Email, isRead: boolean): void {
    if (!this.currentServer) return;
    const previous = email.isRead;
    email.isRead = isRead; // Optimistic update
    this.cdr.markForCheck();

    this.emailService.markEmailRead(this.currentServer, email.id, isRead).subscribe({
      next: () => {
        // Keep the service cache and sidebar unread indicator in sync
        this.emailService.patchCachedEmail(email.id, { isRead });
        this.emailService.refreshSyncStatus();
      },
      error: (err) => {
        console.error('Error updating read state:', err);
        email.isRead = previous; // Rollback on failure
        this.msg.error('Lesestatus konnte nicht aktualisiert werden');
        this.cdr.markForCheck();
      },
    });
  }

  /**
   * Toggle the star/flag of an email with optimistic UI update.
   * Works for both the list and the detail view.
   */
  toggleStar(email: Email, event?: Event): void {
    event?.stopPropagation();
    if (!this.currentServer) return;
    const previous = email.isStarred;
    email.isStarred = !previous; // Optimistic update
    this.cdr.markForCheck();

    this.emailService.markEmailFlagged(this.currentServer, email.id, email.isStarred).subscribe({
      next: () => {
        this.emailService.patchCachedEmail(email.id, { isStarred: email.isStarred });
      },
      error: (err) => {
        console.error('Error updating flag state:', err);
        email.isStarred = previous; // Rollback on failure
        this.msg.error('Stern-Status konnte nicht aktualisiert werden');
        this.cdr.markForCheck();
      },
    });
  }

  selectAllEmails(checked: boolean) {
    this.selectedEmails.clear();
    if (checked) {
      this.filteredEmails.forEach((email) => this.selectedEmails.add(email.id));
    }
    this.cdr.markForCheck();
  }

  clearSelection(): void {
    this.selectedEmails.clear();
    this.cdr.markForCheck();
  }

  markSelectedReadState(isRead: boolean): void {
    if (this.selectedEmails.size === 0 || !this.currentServer || this.processingBulkAction) return;
    const ids = Array.from(this.selectedEmails).filter((id) => !id.startsWith('draft-'));
    if (ids.length === 0) return;

    this.processingBulkAction = true;
    this.cdr.markForCheck();

    const calls = ids.map((id) => this.emailService.markEmailRead(this.currentServer!, id, isRead));
    forkJoin(calls).subscribe({
      next: () => {
        const idSet = new Set(ids);
        this.emails = this.emails.map((e) => (idSet.has(e.id) ? { ...e, isRead } : e));
        if (this.selectedEmail && idSet.has(this.selectedEmail.id)) {
          this.selectedEmail = { ...this.selectedEmail, isRead };
        }
        ids.forEach((id) => this.emailService.patchCachedEmail(id, { isRead }));
        this.emailService.refreshSyncStatus();
        this.selectedEmails.clear();
        this.processingBulkAction = false;
        this.msg.success(
          `${ids.length} E-Mail(s) als ${isRead ? 'gelesen' : 'ungelesen'} markiert`
        );
        this.cdr.markForCheck();
      },
      error: () => {
        this.processingBulkAction = false;
        this.msg.error('Lesestatus konnte nicht für alle E-Mails aktualisiert werden');
        this.cdr.markForCheck();
      },
    });
  }

  moveSelectedEmails(targetMailbox: string): void {
    if (this.selectedEmails.size === 0 || !this.currentServer || this.processingBulkAction) return;
    const ids = Array.from(this.selectedEmails).filter((id) => !id.startsWith('draft-'));
    if (ids.length === 0) return;

    this.processingBulkAction = true;
    this.cdr.markForCheck();

    const calls = ids.map((id) =>
      this.emailService.moveEmail(this.currentServer!, id, targetMailbox)
    );
    forkJoin(calls).subscribe({
      next: () => {
        const idSet = new Set(ids);
        this.emails = this.emails.filter((e) => !idSet.has(e.id));
        this.total = Math.max(0, this.total - ids.length);
        if (this.selectedEmail && idSet.has(this.selectedEmail.id)) {
          this.unselectEmail();
        }
        this.selectedEmails.clear();
        this.processingBulkAction = false;
        this.msg.success(`${ids.length} E-Mail(s) nach „${targetMailbox}“ verschoben`);
        this.emailService.triggerRefresh();
        this.cdr.markForCheck();
      },
      error: () => {
        this.processingBulkAction = false;
        this.msg.error('Einige E-Mails konnten nicht verschoben werden');
        this.cdr.markForCheck();
      },
    });
  }

  deleteEmailItem(email: Email, event: Event): void {
    event.stopPropagation();
    event.preventDefault();

    if (email.id.startsWith('draft-') && this.currentServer) {
      const draftId = Number(email.id.slice('draft-'.length));
      this.modal.confirm({
        nzTitle: 'Entwurf löschen?',
        nzContent: 'Möchten Sie diesen Entwurf wirklich löschen?',
        nzOkText: 'Löschen',
        nzOkType: 'primary',
        nzOkDanger: true,
        nzOnOk: () => {
          this.emailService.deleteDraft(this.currentServer!, draftId).subscribe({
            next: () => {
              this.msg.success('Entwurf gelöscht');
              this.emails = this.emails.filter((e) => e.id !== email.id);
              this.selectedEmails.delete(email.id);
              this.total = Math.max(0, this.total - 1);
              if (this.selectedEmail?.id === email.id) {
                this.unselectEmail();
              }
              this.cdr.markForCheck();
            },
            error: (err) => {
              console.error('Error deleting draft:', err);
              this.msg.error('Entwurf konnte nicht gelöscht werden');
            },
          });
        },
      });
      return;
    }

    if (!this.currentServer) {
      this.msg.error('Server-Kontext fehlt.');
      return;
    }

    this.modal.confirm({
      nzTitle: 'E-Mail löschen?',
      nzContent: `Möchten Sie die E-Mail "${email.subject || '(Kein Betreff)'}" wirklich vom Server löschen?`,
      nzOkText: 'Löschen',
      nzOkType: 'primary',
      nzOkDanger: true,
      nzOnOk: () => {
        this.emailService.deleteEmail(this.currentServer!, email.id).subscribe({
          next: () => {
            this.msg.success('E-Mail erfolgreich gelöscht');
            this.emails = this.emails.filter((e) => e.id !== email.id);
            this.selectedEmails.delete(email.id);
            this.total = Math.max(0, this.total - 1);
            if (this.selectedEmail?.id === email.id) {
              this.unselectEmail();
            }
            this.cdr.markForCheck();
          },
          error: (err) => {
            console.error('Error deleting email:', err);
            this.msg.error('Fehler beim Löschen der E-Mail');
            this.cdr.markForCheck();
          },
        });
      },
    });
  }

  deleteSelectedEmails(): void {
    if (this.selectedEmails.size === 0 || !this.currentServer) return;

    const count = this.selectedEmails.size;
    this.modal.confirm({
      nzTitle: `${count} E-Mail(s) löschen?`,
      nzContent: `Möchten Sie ${count} ausgewählte E-Mail(s) wirklich unwiderruflich vom Server löschen?`,
      nzOkText: 'Ausgewählte löschen',
      nzOkType: 'primary',
      nzOkDanger: true,
      nzOnOk: () => {
        const toDelete = Array.from(this.selectedEmails);
        const calls = toDelete.map((id) => {
          if (id.startsWith('draft-')) {
            const draftId = Number(id.slice('draft-'.length));
            return this.emailService.deleteDraft(this.currentServer!, draftId);
          }
          return this.emailService.deleteEmail(this.currentServer!, id);
        });

        forkJoin(calls).subscribe({
          next: () => {
            this.msg.success(`${count} E-Mail(s) erfolgreich gelöscht`);
            const deletedSet = new Set(toDelete);
            this.emails = this.emails.filter((e) => !deletedSet.has(e.id));
            this.total = Math.max(0, this.total - count);
            if (this.selectedEmail && deletedSet.has(this.selectedEmail.id)) {
              this.unselectEmail();
            }
            this.selectedEmails.clear();
            this.cdr.markForCheck();
          },
          error: (err) => {
            console.error('Error during bulk deletion:', err);
            this.msg.error('Einige E-Mails konnten nicht gelöscht werden');
            if (this.isSearchMode && this.searchQuery.trim()) {
              this.performSearch();
            } else {
              this.loadEmails(true);
            }
            this.cdr.markForCheck();
          },
        });
      },
    });
  }

  selectedEmail: Email | null = null;

  selectEmail(email: Email) {
    // Drafts open in the compose modal instead of the reading pane
    if (email.id.startsWith('draft-')) {
      this.openDraft(Number(email.id.slice('draft-'.length)));
      return;
    }

    if (this.selectedEmail && this.selectedEmail.id === email.id) {
      this.selectedEmail = null;
      this.cdr.markForCheck();
      return;
    }

    this.selectedEmail = email;
    this.showTranslation = false;
    this.translateError = null;
    this.aiPanelExpanded = false;
    if (this.currentServer) {
      this.emailService.clearNewArrivals(this.currentServer);
    }
    // Reset AI state for the newly selected email
    this.smartReplies = null;
    this.loadingSmartReplies = false;
    this.attachmentSummaries = {};
    this.loadingSummaryIds.clear();
    this.attachmentSources = {};
    this.attachmentOcrAvailable = {};
    this.attachmentOcrTexts = {};
    this.loadingOcrIds.clear();
    this.ocrTextVisible.clear();
    this.cdr.markForCheck();

    // Mark email as read when opened
    if (!email.isRead) {
      this.setEmailReadState(email, true);
    }

    // Fetch attachments if available (check server name)
    if (this.currentServer) {
      this.emailService.getAttachments(this.currentServer, email.id).subscribe({
        next: (res) => {
          if (res.success && res.attachments) {
            this.selectedEmail!.attachments = res.attachments.map((att) => ({
              id: String(att.id),
              filename: att.file_name,
              size: att.size,
              mimeType: att.mime_type,
              url: '', // Not used for now, logic handled in component
            }));
            this.cdr.markForCheck();
            // Lazily load AI summaries for all attachments
            res.attachments.forEach((att) => this.loadAttachmentSummary(att.id));
          }
        },
        error: (err) => console.error('Failed to load attachments', err),
      });
    }
  }

  // ── AI features ───────────────────────────────────────────────────────────

  /**
   * Generates smart reply suggestions for the currently selected email.
   */
  generateSmartReplies() {
    if (!this.selectedEmail || !this.currentServer || this.loadingSmartReplies) return;

    this.loadingSmartReplies = true;
    this.smartReplies = null;
    this.cdr.markForCheck();

    this.emailService
      .getSmartReplies(this.currentServer, this.selectedEmail.id)
      .subscribe({
        next: (res) => {
          this.smartReplies = res.replies || [];
          this.loadingSmartReplies = false;
          if (this.smartReplies.length === 0) {
            this.msg.warning('Keine Antwortvorschläge möglich');
          }
          this.cdr.markForCheck();
        },
        error: (err) => {
          console.error('Error generating smart replies:', err);
          this.loadingSmartReplies = false;
          this.msg.error('Antwortvorschläge konnten nicht erzeugt werden');
          this.cdr.markForCheck();
        },
      });
  }

  /**
   * Opens the compose modal with a suggestion prefilled as reply text.
   */
  useSmartReply(reply: string) {
    if (!this.selectedEmail) return;

    const subject = this.selectedEmail.subject.startsWith('Re:')
      ? this.selectedEmail.subject
      : `Re: ${this.selectedEmail.subject}`;

    this.composeData = {
      action: 'reply',
      to: this.extractEmailAddress(this.selectedEmail.from),
      subject,
      content: reply,
      htmlContent: `<p>${reply.replace(/\n/g, '<br>')}</p>`,
    };
    this.isComposeVisible = true;
    this.cdr.markForCheck();
  }

  /**
   * Loads (or generates) the AI summary for one attachment.
   * Results are cached in the backend — repeated opens are instant.
   */
  private loadAttachmentSummary(attachmentId: string | number) {
    if (!this.currentServer || attachmentId === undefined || attachmentId === null) return;

    const key = String(attachmentId);
    if (this.attachmentSummaries[key] !== undefined) return;

    this.loadingSummaryIds.add(key);
    this.cdr.markForCheck();

    this.emailService.getAttachmentSummary(this.currentServer, key).subscribe({
      next: (res) => {
        this.loadingSummaryIds.delete(key);
        if (res.summary) {
          this.attachmentSummaries[key] = res.summary;
        }
        if (res.source === 'ocr') {
          this.attachmentSources[key] = 'ocr';
        }
        if (res.hasOcrPdf) {
          this.attachmentOcrAvailable[key] = true;
        }
        this.cdr.markForCheck();
      },
      error: (err) => {
        console.error(`Failed to summarize attachment ${key}:`, err);
        this.loadingSummaryIds.delete(key);
        this.cdr.markForCheck();
      },
    });
  }

  /**
   * Toggles the OCR text panel for a scanned attachment (lazy load).
   */
  toggleOcrText(attachmentId: string | number) {
    if (!this.currentServer || attachmentId === undefined || attachmentId === null) return;

    const key = String(attachmentId);
    if (this.ocrTextVisible.has(key)) {
      this.ocrTextVisible.delete(key);
      this.cdr.markForCheck();
      return;
    }
    this.ocrTextVisible.add(key);
    if (this.attachmentOcrTexts[key] !== undefined || this.loadingOcrIds.has(key)) {
      this.cdr.markForCheck();
      return;
    }

    this.loadingOcrIds.add(key);
    this.cdr.markForCheck();

    this.emailService.getAttachmentOcr(this.currentServer, key).subscribe({
      next: (res) => {
        this.loadingOcrIds.delete(key);
        if (res.ocrText) {
          this.attachmentOcrTexts[key] = res.ocrText;
        }
        if (res.hasOcrPdf) {
          this.attachmentOcrAvailable[key] = true;
        }
        this.cdr.markForCheck();
      },
      error: (err) => {
        console.error(`Failed to load OCR text for attachment ${key}:`, err);
        this.loadingOcrIds.delete(key);
        this.ocrTextVisible.delete(key);
        this.msg.error('OCR-Text konnte nicht geladen werden');
        this.cdr.markForCheck();
      },
    });
  }

  downloadOcrPdf(attachment: Attachment) {
    if (!this.currentServer || !attachment.id) return;

    this.emailService
      .downloadOcrPdf(this.currentServer, attachment.id)
      .subscribe({
        next: (blob) => {
          const url = window.URL.createObjectURL(blob);
          const link = document.createElement('a');
          link.href = url;
          const base = (attachment.filename || 'dokument').replace(/\.[^.]+$/, '');
          link.download = `${base}.ocr.pdf`;
          link.click();
          window.URL.revokeObjectURL(url);
        },
        error: (err) => {
          console.error('OCR PDF download failed', err);
          this.msg.error('Durchsuchbares PDF konnte nicht geladen werden');
        },
      });
  }

  downloadAttachment(attachment: Attachment) {
    if (!this.currentServer || !this.selectedEmail || !attachment.id) return;

    this.emailService
      .downloadAttachment(this.currentServer, attachment.id)
      .subscribe({
        next: (blob) => {
          const url = window.URL.createObjectURL(blob);
          const link = document.createElement('a');
          link.href = url;
          link.download = attachment.filename || 'download';
          link.click();
          window.URL.revokeObjectURL(url);
        },
        error: (err) => {
          console.error('Download failed', err);
          this.msg.error('Anhang konnte nicht heruntergeladen werden');
        },
      });
  }

  deleteCurrentEmail() {
    // Drafts are deleted locally without touching the IMAP server
    if (this.selectedEmail?.id.startsWith('draft-') && this.currentServer) {
      const draftId = Number(this.selectedEmail.id.slice('draft-'.length));
      const draftEmailId = this.selectedEmail.id;
      this.emailService.deleteDraft(this.currentServer, draftId).subscribe({
        next: () => {
          this.msg.success('Entwurf gelöscht');
          this.emails = this.emails.filter((e) => e.id !== draftEmailId);
          this.total = Math.max(0, this.total - 1);
          this.unselectEmail();
          this.cdr.markForCheck();
        },
        error: (err) => {
          console.error('Error deleting draft:', err);
          this.msg.error('Entwurf konnte nicht gelöscht werden');
        },
      });
      return;
    }

    if (!this.selectedEmail || !this.currentServer) {
      if (!this.currentServer) {
        this.msg.error('Server-Kontext fehlt. Löschen nicht möglich.');
      }
      return;
    }

    this.modal.confirm({
      nzTitle: 'E-Mail löschen?',
      nzContent:
        'Möchten Sie diese E-Mail wirklich unwiderruflich vom Server löschen?',
      nzOkText: 'Löschen',
      nzOkType: 'primary',
      nzOkDanger: true,
      nzOnOk: () => {
        const emailId = this.selectedEmail!.id;
        this.emailService.deleteEmail(this.currentServer!, emailId).subscribe({
          next: () => {
            this.msg.success('E-Mail erfolgreich gelöscht');
            this.emails = this.emails.filter((e) => e.id !== emailId);
            this.total = Math.max(0, this.total - 1);
            this.unselectEmail();
            this.cdr.markForCheck();
          },
          error: (err) => {
            console.error('Error deleting email:', err);
            this.msg.error('Fehler beim Löschen der E-Mail');
            this.cdr.markForCheck();
          },
        });
      },
      nzCancelText: 'Abbrechen',
    });
  }

  forwardEmail() {
    if (!this.selectedEmail) return;
    this.navigateToCompose('forward');
  }

  private navigateToCompose(action: 'reply' | 'forward', files: File[] = []) {
    if (!this.selectedEmail) return;

    const subjectPrefix = action === 'reply' ? 'Re: ' : 'Fwd: ';
    let subject = this.selectedEmail.subject;
    if (!subject.startsWith(subjectPrefix)) {
      subject = subjectPrefix + subject;
    }

    // Improve content extraction: Prefer text, but use HTML if text is missing or placeholder
    let emailBody = this.selectedEmail.content;
    let htmlBody =
      this.selectedEmail.htmlContent ||
      this.selectedEmail.content?.replace(/\n/g, '<br>') ||
      '';

    // Basic reply content formatting
    let content = '';
    let htmlContent = '';

    if (action === 'reply') {
      content = `\n\nOn ${new Date(this.selectedEmail.timestamp).toLocaleString()}, ${this.selectedEmail.from} wrote:\n> ${emailBody.replace(/\n/g, '\n> ')}`;
      htmlContent = `<br><br><div class="gmail_quote">On ${new Date(this.selectedEmail.timestamp).toLocaleString()}, ${this.selectedEmail.from} wrote:<br><blockquote class="gmail_quote" style="margin: 0 0 0 .8ex; border-left: 1px #ccc solid; padding-left: 1ex;">${htmlBody}</blockquote></div>`;
    } else {
      content = `\n\n---------- Forwarded message ---------\nFrom: ${this.selectedEmail.from}\nDate: ${new Date(this.selectedEmail.timestamp).toLocaleString()}\nSubject: ${this.selectedEmail.subject}\nTo: ${this.selectedEmail.to}\n\n${emailBody}`;
      htmlContent = `<br><br><div class="forward_quote">---------- Forwarded message ---------<br>From: ${this.selectedEmail.from}<br>Date: ${new Date(this.selectedEmail.timestamp).toLocaleString()}<br>Subject: ${this.selectedEmail.subject}<br>To: ${this.selectedEmail.to}<br><br></div>${htmlBody}`;
    }

    this.composeData = {
      action,
      to:
        action === 'reply'
          ? this.extractEmailAddress(this.selectedEmail.from)
          : '',
      subject,
      content, // Plain text fallback
      htmlContent, // HTML content
      attachments: files, // Pass downloaded files if any (mainly for drag-drop later, currently empty for forward)
      originalAttachments:
        action === 'forward' ? this.selectedEmail.attachments : [],
    };
    this.isComposeVisible = true;
  }

  closeComposeModal() {
    this.isComposeVisible = false;
    this.composeData = null;
  }

  private extractEmailAddress(fromStr: string): string {
    const match = fromStr.match(/<(.+)>/);
    return match ? match[1] : fromStr;
  }

  replyToEmail() {
    if (!this.selectedEmail) return;
    this.navigateToCompose('reply');
  }

  onTranslate() {
    this.showTranslation = !this.showTranslation;
  }

  /**
   * Requests an on-demand translation for the selected email. The result is
   * merged into the local email without changing the original/translation
   * toggle state.
   */
  translateSelectedEmail(): void {
    if (!this.selectedEmail || !this.currentServer || this.translatingEmailId) {
      return;
    }

    const emailId = this.selectedEmail.id;
    const server = this.currentServer;

    this.translatingEmailId = emailId;
    this.translateError = null;
    this.cdr.markForCheck();

    this.emailService.translateEmail(server, emailId).subscribe({
      next: (res) => {
        if (this.translatingEmailId === emailId) {
          this.translatingEmailId = null;
        }
        if (this.selectedEmail?.id !== emailId) {
          this.cdr.markForCheck();
          return;
        }

        const email = this.selectedEmail;
        if (res.sourceLanguage) {
          email.languageCode = res.sourceLanguage;
        }
        if (res.sourceLanguageName) {
          email.languageName = res.sourceLanguageName;
        }

        if (res.translated) {
          email.aiTranslated = true;
          email.translatedContent = res.translatedContent || undefined;
          email.translatedHtmlContent = res.translatedHtmlContent || undefined;
          this.translateError = null;
        } else {
          this.translateError =
            res.message || 'Es konnte keine Übersetzung erzeugt werden.';
        }

        this.cdr.markForCheck();
      },
      error: (err) => {
        if (this.translatingEmailId === emailId) {
          this.translatingEmailId = null;
        }
        if (this.selectedEmail?.id === emailId) {
          this.translateError =
            err?.error?.message || 'Die Übersetzung ist fehlgeschlagen.';
        }
        this.cdr.markForCheck();
      },
    });
  }

  formatSenderName(from?: string): string {
    if (!from) return 'Unbekannter Absender';
    const name = from.split('<')[0].trim();
    return name || from;
  }

  formatSenderAddress(from?: string): string {
    if (!from) return '';
    const match = from.match(/<([^>]+)>/);
    return match ? match[1] : '';
  }

  formatRecipients(recipients?: EmailRecipient[]): string {
    if (!recipients || recipients.length === 0) return 'Ich';
    const formatted = recipients
      .map((r) => {
        if (typeof r === 'string') return r.trim();
        if (r && typeof r === 'object') {
          if (r.name && r.address) return `${r.name} <${r.address}>`;
          return r.address || r.name || '';
        }
        return '';
      })
      .filter((s) => s.length > 0);
    return formatted.length > 0 ? formatted.join(', ') : 'Ich';
  }

  dismissSmartReplies(): void {
    this.smartReplies = null;
    this.cdr.markForCheck();
  }

  openSourceModal(): void {
    if (!this.selectedEmail) return;
    this.isSourceModalVisible = true;
    this.cdr.markForCheck();
  }

  closeSourceModal(): void {
    this.isSourceModalVisible = false;
    this.cdr.markForCheck();
  }

  openShortcutsModal(): void {
    this.isShortcutsModalVisible = true;
    this.cdr.markForCheck();
  }

  closeShortcutsModal(): void {
    this.isShortcutsModalVisible = false;
    this.cdr.markForCheck();
  }

  formatSmartDate(dateValue: Date | string): string {
    const date = dateValue instanceof Date ? dateValue : new Date(dateValue);
    if (isNaN(date.getTime())) return '';
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startOfYesterday = startOfToday - 86400000;
    const startOfWeek = startOfToday - 6 * 86400000;
    const ts = date.getTime();

    if (ts >= startOfToday) {
      return date.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
    }
    if (ts >= startOfYesterday) {
      return 'Gestern';
    }
    if (ts >= startOfWeek) {
      return date.toLocaleDateString('de-DE', { weekday: 'short' });
    }
    if (date.getFullYear() === now.getFullYear()) {
      return date.toLocaleDateString('de-DE', { day: '2-digit', month: 'short' });
    }
    return date.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit' });
  }

  getAttachmentIcon(att: Attachment): string {
    const mime = (att.mimeType || '').toLowerCase();
    const name = (att.filename || '').toLowerCase();
    if (mime.includes('pdf') || name.endsWith('.pdf')) return 'file-pdf';
    if (mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg|bmp)$/.test(name)) return 'file-image';
    if (mime.includes('word') || /\.(docx?|odt)$/.test(name)) return 'file-word';
    if (mime.includes('excel') || mime.includes('spreadsheet') || /\.(xlsx?|csv|ods)$/.test(name)) return 'file-excel';
    if (mime.includes('zip') || mime.includes('archive') || /\.(zip|rar|7z|tar|gz)$/.test(name)) return 'file-zip';
    if (mime.startsWith('text/') || /\.(txt|md|json|xml|log)$/.test(name)) return 'file-text';
    return 'file';
  }

  printCurrentEmail(): void {
    if (!this.selectedEmail) return;
    const printWin = window.open('', '_blank', 'width=800,height=600');
    if (!printWin) {
      window.print();
      return;
    }
    const escapeHtml = (value: string) =>
      value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    const body =
      this.selectedEmail.htmlContent ||
      `<pre style="white-space:pre-wrap;font-family:inherit;">${escapeHtml(this.selectedEmail.content || '')}</pre>`;
    printWin.document.write(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(this.selectedEmail.subject || 'E-Mail')}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; padding: 24px; color: #222; }
    .meta { border-bottom: 1px solid #ddd; padding-bottom: 12px; margin-bottom: 16px; font-size: 13px; color: #555; }
    h1 { font-size: 20px; margin: 0 0 8px; color: #111; }
  </style>
</head>
<body>
  <div class="meta">
    <h1>${escapeHtml(this.selectedEmail.subject || '')}</h1>
    <div><strong>Von:</strong> ${escapeHtml(this.selectedEmail.from || '')}</div>
    <div><strong>An:</strong> ${escapeHtml(this.formatRecipients(this.selectedEmail.to))}</div>
    <div><strong>Datum:</strong> ${escapeHtml(new Date(this.selectedEmail.timestamp).toLocaleString('de-DE'))}</div>
  </div>
  <div>${body}</div>
</body>
</html>`);
    printWin.document.close();
    printWin.focus();
    printWin.print();
  }
}
