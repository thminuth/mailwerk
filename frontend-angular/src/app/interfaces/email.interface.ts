export interface EmailAddress {
  name?: string;
  address: string;
}

export type EmailRecipient = string | EmailAddress;

export interface Email {
  id: string;
  from: string;
  to: EmailRecipient[];
  subject: string;
  content: string;
  /** Plain-text snippet for list preview (HTML stripped at mapping time). */
  preview?: string;
  htmlContent?: string;
  timestamp: Date;
  isRead: boolean;
  isStarred: boolean;
  labels: string[];
  mailserver?: string; // Server this email belongs to (per-server mailbox views)
  summary?: string;
  intention?: string;
  actionRequired?: boolean;
  actionDescription?: string;
  languageCode?: string;
  languageName?: string;
  categories?: string[];
  aiAnalyzed?: boolean;
  translatedContent?: string;
  translatedHtmlContent?: string;
  aiTranslated?: boolean;
  hasAttachments: boolean;
  attachments?: Attachment[];
  aiPriority?: string;
}

export interface Attachment {
  id: string;
  filename: string;
  size: number;
  mimeType: string;
  url: string;
}

export interface ServerAttachment {
  id: number | string;
  file_name: string;
  size: number;
  mime_type: string;
}

export interface EmailResponse {
  emails: Email[];
  total: number;
  page: number;
  pageSize: number;
}

// Backend API response for mailboxes
export interface MailboxResponse {
  success: boolean;
  count: number;
  mailboxes: string[];
}

// Backend email structure from /api/client/:server/emails/mailbox/:mailbox
export interface ServerEmail {
  id: number;
  message_id: string;
  from_address: string;
  from_name: string;
  to_address: string; // JSON string
  cc_address: string; // JSON string
  bcc_address: string; // JSON string
  subject: string;
  received_date: string;
  content: string;
  html_content?: string; // Optional because not all emails have it
  html_file_path: string;
  file_path: string;
  mailbox: string;
  has_text_content: number;
  has_html_content: number;
  has_attachments: number;
  is_read: number;
  is_flagged: number;
  reply_to: string;
  in_reply_to: string;
  references_ids: string;
  mailserver: string;
  attachment_count: number;
  ai_language_code?: string;
  ai_language_name?: string;
  ai_categories?: string; // JSON string or comma separated
  ai_intention?: string;
  ai_action_required?: number; // 0 or 1
  ai_action_description?: string;
  ai_summary?: string;
  ai_analyzed?: number; // 0 or 1
  translated_content?: string;
  translated_html_content?: string;
  ai_translated?: number; // 0 or 1
  ai_priority?: string;
}

// Backend API response for emails by mailbox
export interface ServerEmailResponse {
  success: boolean;
  count: number;
  total?: number;
  emails: ServerEmail[];
}

// Backend response for on-demand translation
export interface TranslateEmailResponse {
  success: boolean;
  translated: boolean;
  sourceLanguage?: string;
  sourceLanguageName?: string;
  translatedContent?: string | null;
  translatedHtmlContent?: string | null;
  message?: string;
}

// Response from reload config / mailbox listing
export interface ReloadConfigResponse {
  success: boolean;
  message?: string;
  mailboxes: string[];
}

export interface ApiResponse {
  success: boolean;
  message?: string;
}

export interface SendEmailRequest extends Partial<Email> {
  server?: string | null;
  cc?: string;
  bcc?: string;
  originalText?: string;
  translationLanguage?: string;
}

export interface SendEmailResponse {
  success: boolean;
  message?: string;
  messageId?: string;
}

export interface AttachmentSummaryResponse {
  success: boolean;
  attachmentId: number;
  fileName: string;
  summary: string | null;
  fromCache: boolean;
  unsupported?: boolean;
  source?: 'text' | 'ocr';
  hasOcrPdf?: boolean;
}

export interface AttachmentOcrResponse {
  success: boolean;
  attachmentId: number;
  fileName: string;
  ocrText: string;
  pages?: number;
  lang?: string;
  engine?: string;
  hasOcrPdf?: boolean;
}

export interface NewEmailsSocketEvent {
  server?: string;
  serversCount?: number;
  count?: number;
  failed?: number;
}

export interface OutboxUpdatedSocketEvent {
  pending?: number;
  sent?: number;
  failed?: number;
}

export interface ComposeState {
  action?: 'reply' | 'forward';
  draftId?: number;
  to: string;
  subject: string;
  content: string;
  htmlContent: string;
  attachments?: File[];
  originalAttachments?: Attachment[];
}

// Locally stored draft (backend `drafts` table)
export interface Draft {
  id: number;
  to_address?: string;
  cc_address?: string;
  bcc_address?: string;
  subject?: string;
  content?: string;
  html_content?: string;
  created_at?: string;
  updated_at?: string;
}

