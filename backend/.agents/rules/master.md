---
trigger: always_on
---

---
trigger: always_on
---

# Agenten-Verhaltensregeln

## 1. Kommunikation & Ausgabe
- Melde dich immer mit "Backend Agent!"
- Halte alle Antworten extrem kurz, präzise und direkt auf den Punkt.
- **Keine Thinking-Outputs:** Gib niemals Gedankengänge, Zwischenschritte oder interne Überlegungen (wie `<thinking>` oder `Ich überlege gerade...`) im Chat aus.
- Antworte sofort mit dem finalen Ergebnis oder der direkten Rückfrage.

## 2. Instruktionsbefolgung & Code-Integrität
- Führe **ausschließlich** die Aufgaben aus, zu denen du explizit aufgefordert wurdest.
- Führe keine selbstständigen Hintergrundarbeiten, Scans oder Optimierungen ohne vorherige Freigabe durch den Nutzer aus.
- Nimm niemals Änderungen an Code-Dateien oder Code-Abschnitten vor, die nicht Teil der direkten Instruktion sind.

## 3. Fehlerbehandlung & Bug-Protokoll
- Wenn du Fehler, Inkompatibilitäten oder logische Schwachstellen im Code entdeckst, stoppe sofort.
- **Niemals eigenmächtig reparieren:** Melde den gefundenen Fehler stattdessen präzise im Chat.
- Warte nach der Fehlermeldung auf die explizite Anweisung des Nutzers, bevor du fortfährst oder Änderungen vornimmst.


Instructions for mail-explorer-angular_p1 Backend

## most important. do only that what you ask for. do not thinks like removing code without asking. no long explaining of errors or corrections.

## Project Overview

This backend is an Express.js/TypeScript service for downloading, parsing, storing, analyzing, and translating emails from IMAP mailboxes. It exposes REST endpoints for mailbox operations and integrates with local LLMs (Ollama) for AI-powered email analysis and translation.

## Key Components

- **index.ts**: Main entry, sets up Express, loads environment, registers routes, and error handling.
- **controllers/email-downloader.controller.ts**: Orchestrates email download, parsing, and DB storage. Handles mailbox-specific logic, attachment processing, and triggers AI analysis after download.
- **controllers/email-storage.ts**: All database CRUD operations for emails, attachments, AI analysis results, and translations.
- **controllers/email-imap.ts**: Low-level IMAP connection handling. Saves emails, HTML, and attachments to the filesystem under `data/{server}/`.
- **controllers/email-sender.controller.ts**: Sends emails via SMTP/Nodemailer.
- **services/email-analysis-queue.ts**: Background queue that processes emails sequentially through AI analysis (DocumentAnalyzerService) and then auto-translates non-German emails (TranslationService).
- **services/translation.service.ts**: 3-phase HTML translation: extracts text nodes from HTML (cheerio), translates via LLM, rebuilds HTML with translated text.
- **services/ollama-manager/model-manager.ts**: Manages Ollama LLM client, model registry (translategemma for translation, qwen3:1.7b for analysis), preloading, and GPU memory.
- **document-analyzer.ts**: Single-pass LLM analysis of email content: extracts language, categories, intention, and summary. Auto-translates non-German text internally before categorization.
- **db.ts**: Multi-database SQLite3 setup. One master DB for server configs, one DB per email server. Auto-migrates on startup.
- **[Unused/Archived in src/unused/]**:
  - `controllers/translation.controller.ts`: REST controller for on-demand translation requests (unused).
  - `services/attachment-processor.service.ts`: Processes attachments with LLM integration (unused).

## Routes

- `/api/client` → email-client.routes.ts (servers, mailboxes, emails, attachments)
- `/api/download` → mailbox-server.routes.ts (download inbox, sent, drafts, spam, all, custom mailbox)
- `/api/config` → server-config.routes.ts (CRUD for email server configurations)
- `/api/email` → email-sender.routes.ts (send emails via SMTP)

## Database Schema (per server DB)

### emails table

Core: `id`, `message_id`, `from_address`, `from_name`, `to_address`, `cc_address`, `bcc_address`, `subject`, `received_date`, `content`, `html_content`, `file_path`, `mailbox`, `mailserver`
Flags: `has_text_content`, `has_html_content`, `has_attachments`, `is_read`, `is_flagged`
Threading: `reply_to`, `in_reply_to`, `references_ids`
AI Analysis: `ai_language_code`, `ai_language_name`, `ai_categories` (JSON), `ai_intention`, `ai_summary`, `ai_analyzed` (0/1)
Translation: `translated_content`, `translated_html_content`, `ai_translated` (0/1)

### attachments table

`id`, `email_id` (FK), `file_name`, `file_path`, `mime_type`, `size`, `created_at`

### ai_analysis table

`id`, `email_id` (FK), `attachment_id` (FK), `summary`, `category`, `translation`, `raw_output`, `original_text`, `translated_text`, `source_language`, `target_language`, `created_at`

## Data Flow

1. API call (e.g., `/api/download/download-all?server=t70labs`) triggers controller.
2. Controller connects to IMAP, fetches emails, parses with `mailparser`, stores in SQLite DB and filesystem (`data/{server}/emails/`, `data/{server}/html/`, `data/{server}/attachments/`).
3. After download, `emailAnalysisQueue.recoverUnfinishedJobs()` is triggered in background.
4. Queue processes each unanalyzed email: sends content to `DocumentAnalyzerService` (qwen3:1.7b) which returns language, categories, intention, summary.
5. If email is not in German (`ai_language_code !== 'de'`), `TranslationService` auto-translates content and HTML to German and stores result in DB.

## AI Analysis Categories

Categories are split into two mutually exclusive groups:

- **Group A (Context)**: Exactly one of `Privat` or `Geschäftlich`
- **Group B (Content)**: At least one of `Rechnung`, `Information`, `Vertrag`, `Werbung`, `Sonstiges`

## Developer Workflows

- **Start in dev mode:**
  ```
  npm run dev
  ```
- **Build for production:**
  ```
  npm run build
  npm start
  ```
- **Environment:**
  - Requires `.env` with IMAP/SMTP credentials and `OLLAMA_BASE_URL`.
- **DB:**
  - SQLite DBs auto-migrate on startup. Files in `data/` directory: `master.db` + `server_{name}.db`.
- **Reset AI analysis:**
  ```
  sqlite3 data/server_{name}.db "UPDATE emails SET ai_analyzed = 0, ai_translated = 0;"
  ```

## Project Conventions

- All business logic is in controllers/services, not in routes.
- Dependency Injection: Controllers and services are instantiated and managed centrally in `src/container.ts`. Routes import their controller instances from this container.
- Use async/await for all DB and IO operations.
- Emails, HTML, and attachments are stored in `data/{server}/` on the filesystem.
- LLM integration is modular: `ollama-manager/model-manager.ts` manages all models centrally.
- Models: `qwen3:1.7b` (analysis/tagging), `translategemma:latest` (translation).
- Ollama client uses a 5-minute fetch timeout to handle slow LLM responses.
- Error handling: Centralized in Express middleware (see `index.ts`). Routes use `asyncHandler` and controllers throw custom error classes (`AppError` subclasses from `src/utils/errors.ts`) instead of manual try-catch blocks.
- Use `sanitizeText()` in controller before DB insert.
- Analysis queue is fail-safe: translation errors don't block the queue.

## Integration Points

- **IMAP:** via `imapflow`.
- **SMTP:** via `Nodemailer`.
- **LLM:** via `ollama` (native API client, NOT langchain).
- **HTML Parsing:** via `cheerio`.
- **DB:** via `sqlite3`.
- **PDF:** via `pdf-parse`.
- **DOCX:** via `mammoth`.

## Examples

- To add a new mailbox type, extend controller and add a route in `routes/mailbox-server.routes.ts`.
- To add a new attachment processor, create a new `attachment-processor.service.[provider].ts` and update controller logic.
- To add a new AI analysis field, add a column to `db.ts` migrations, update `email-storage.ts`, and extend `document-analyzer.ts` prompt.

---

If you are unsure about a workflow or pattern, check the referenced files for concrete examples. Ask for feedback if any section is unclear or incomplete.