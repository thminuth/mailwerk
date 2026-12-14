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

---

# Mailwerk Backend Instructions

## Project Overview

Express 5 / TypeScript backend for **Mailwerk**: autonomous multi-account IMAP synchronization, asynchronous SMTP dispatch (Outbox queue), SQLite3 storage (WAL mode), multi-provider LLM analysis & translation (Ollama / Mistral / OpenRouter / Gemini), OCR attachment processing, real-time Socket.IO events, drafts, and contact management.

## Key Components

- **src/index.ts**: Entry point. Acquires single-instance lock (`acquireInstanceLock`), configures Express 5, Swagger (`/api-docs`), `/health` (local LAN only), `/temp`, mounts routes, initializes Socket.IO, preloads LLM models, and starts background workers (sync scheduler, AI recovery ticker, outbox worker, one-time contact backfill). Includes global `ECONNRESET` guards and centralized error middleware.
- **src/container.ts**: Central DI container instantiating `emailStorage`, `emailImap`, `emailDownloaderController`, `emailSenderController`, `draftController`, and `emailAiController`.
- **src/db.ts**: Multi-database SQLite3 manager (`busyTimeout = 5000`, `PRAGMA journal_mode = WAL`, deduplicated server DB opens, auto-migrations & views):
  - `data/master.db`: `email_servers`, `outbox`
  - `data/contacts.db`: `contacts`, `contact_meta`
  - `data/server_<name>.db`: `emails`, `attachments`, `drafts`, `ai_analysis`, `attachment_ocr`, `schema_meta`
- **Controllers (`src/controllers/`)**:
  - `email-downloader.controller.ts`: IMAP download orchestration, `mailparser` parsing, DB/file storage, attachment persistence, automatic contact capture.
  - `email-storage.ts`: SQLite CRUD for emails, attachments, server configs, AI analysis, translations, OCR cache, flags, move/delete, and search.
  - `email-imap.ts`: Low-level `imapflow` operations (fetch, read/flag sync, move, delete, append to Sent).
  - `email-sender.controller.ts`: SMTP/Nodemailer dispatch, Sent-folder append, and contact capture.
  - `draft.controller.ts`: CRUD for locally stored email drafts per server DB.
  - `email-ai.controller.ts`: On-demand AI features (Smart Replies, on-demand email translation, attachment summary, OCR text, searchable OCR PDF).
- **Services (`src/services/`)**:
  - `sync-graph.ts`: LangGraph (`@langchain/langgraph`) fan-out/fan-in sync workflow (`loadServers` → parallel `downloadServer` via `Send` → `summarize`), scheduled periodically (`SYNC_INTERVAL_MINUTES`, default 10).
  - `email-analysis-queue.ts`: Per-server async AI pipeline (`EmailAnalysisQueueManager`) with DB-persisted retry state (`ai_attempts`, `ai_next_retry_at`, `ai_error_*`, `ai_eligible`), 60s recovery ticker, and Socket.IO `new-emails` notifications on idle.
  - `analysis-error.ts`: Error classification (`llm_unavailable`, `llm_timeout`, `network`, `invalid_response`, `incomplete_response`, `database`, `internal`) and exponential backoff retry policies.
  - `ollama-manager/model-manager.ts`: Multi-provider LangChain chat model registry (`ollama`, `mistral`, `openrouter`, `gemini`) with two roles: `analyzing` (default `batiai/gemma4-e2b:q4`) and `translation` (default `translategemma:latest`). Native `ollama` client is used exclusively for GPU management (`ps`, preload, unload; 5-minute timeout).
  - `translation.service.ts`: Multi-language text translation for email composition (`POST /api/translate`).
  - `smart-reply.service.ts`: Generates up to 3 short German reply suggestions using the `analyzing` model role.
  - `attachment-summary.service.ts`: Text extraction (`pdf-parse`, `mammoth`, plain text), OCR pipeline (`pdftoppm`, `tesseract` `deu+eng`, `ocrmypdf` sandwich PDFs cached in `attachment_ocr`), and LLM summaries cached in `ai_analysis`.
  - `outbox.service.ts`: Persistent async SMTP outbox worker (`master.db`, attachments under `data/outbox/<id>/`, up to 3 retries with exponential backoff, emits `outbox-updated`).
  - `contact.service.ts`: Separate `contacts.db` with automatic capture, `noreply`/`mailer-daemon` filtering, and one-time backfill from existing server DBs.
  - `socket.service.ts`: Socket.IO server emitting `new-emails` and `outbox-updated`.
- **AI Analysis (`src/document-analyzer.ts` & `src/prompts/analyzer.promptsv3.ts`)**: Dedicated language detection + structured JSON analysis (language, Group A/B categories, priority, action required + description, 2-sentence German summary) + separate chunked HTML/text translation via `cheerio` and the `translation` model role.
- **Utilities & Scripts**:
  - `src/utils/async-handler.ts`, `src/utils/errors.ts` (`AppError` hierarchy)
  - `src/utils/email-file-storage.ts` (`STORE_EMAIL_FILES`: DB is canonical; JSON/HTML snapshots default on in dev, off in prod)
  - `src/utils/instance-guard.ts` (single-instance lock `data/.backend-instance.lock`; disable via `ALLOW_MULTIPLE_INSTANCES=1`)
  - `scripts/cleanup-orphan-files.ts` (`npm run cleanup:orphans` / `npm run cleanup:orphans:apply`)

## Routes

- `/api/client` → `draft.routes.ts` (mounted first) + `email-client.routes.ts` (servers, mailboxes, emails, search, read/flag/move/delete, attachments, smart-replies, on-demand translate, attachment summary/OCR/OCR-PDF, drafts CRUD)
- `/api/download` → `mailbox-server.routes.ts` (`check-setup`, `list-mailboxes`, `download-all`, `/:mailbox`)
- `/api/config` → `server-config.routes.ts` (`/settings` CRUD)
- `/api/email` → `email-sender.routes.ts` (`POST /send` with rate limit & multer attachments → outbox, `GET /outbox`, `DELETE /outbox/:id`)
- `/api/sync` → `sync-status.routes.ts` (`GET /status`)
- `/api/translate` → `translate.routes.ts` (`POST /` multi-language compose translation)
- `/api/contacts` → `contact.routes.ts` (CRUD + `POST /backfill`)
- `/api-docs` → Swagger/OpenAPI UI, `/health` → local LAN health check

## Database Schema

### `master.db`
- `email_servers`: IMAP/SMTP credentials, `secure`, `is_default`, `mailboxes` (JSON)
- `outbox`: `id`, `server_name`, `from_address`, `to_address`, `cc_address`, `bcc_address`, `subject`, `content`, `html_content`, `original_content`, `translation_language`, `sent_content`, `attachment_paths`, `status`, `attempts`, `next_attempt_at`, `last_error`, `message_id`, `created_at`, `sent_at`

### `contacts.db`
- `contacts`: `id`, `email` (UNIQUE), `name`, `source`, `use_count`, `last_used_at`
- `contact_meta`: key/value metadata (e.g., backfill marker)

### `server_<name>.db` (per configured mail server)
- `emails` (`UNIQUE(message_id, mailbox)`):
  - Core: `id`, `message_id`, `uid`, `from_address`, `from_name`, `to_address`, `cc_address`, `bcc_address`, `subject`, `received_date`, `content`, `html_content`, `file_path`, `mailbox`, `mailserver`
  - Flags: `has_text_content`, `has_html_content`, `has_attachments`, `is_read`, `is_flagged`
  - Threading: `reply_to`, `in_reply_to`, `references_ids`
  - AI Analysis: `ai_language_code`, `ai_language_name`, `ai_categories` (JSON), `ai_intention`, `ai_priority`, `ai_action_required`, `ai_action_description`, `ai_summary`, `ai_analyzed` (0/1), `ai_eligible` (0/1)
  - Translation: `translated_content`, `translated_html_content`, `ai_translated` (0/1)
  - Retry tracking: `ai_attempts`, `ai_next_retry_at`, `ai_error_code`, `ai_error_message`, `ai_last_error_at`
- `attachments`: `id`, `email_id` (FK), `file_name`, `file_path`, `mime_type`, `size`, `created_at`
- `drafts`: `id`, `to_address`, `cc_address`, `bcc_address`, `subject`, `content`, `html_content`, `created_at`, `updated_at`
- `ai_analysis`: `id`, `email_id` (FK), `attachment_id` (FK), `summary`, `category`, `translation`, `raw_output`, `original_text`, `translated_text`, `source_language`, `target_language`, `created_at`
- `attachment_ocr`: `id`, `attachment_id` (UNIQUE FK), `ocr_text`, `pages`, `lang`, `engine`, `sandwich_path`, `created_at`
- `schema_meta`: migration markers (e.g., `ai_eligibility_cutoff`)
- Views: `emails_inbox`, `emails_sent`, `emails_trash`, `emails_spam`, `emails_drafts`, `emails_archive`

## AI Analysis Categories & Priority

- **Group A (Context)**: Exactly one of `Privat` | `Geschäftlich`
- **Group B (Content)**: Exactly one of `Rechnung` | `Information` | `Vertrag` | `Werbung` | `Sonstiges`
- **Priority**: `Hoch` | `Normal` | `Niedrig`

## Developer Workflows

- **Dev server (hot-reload):** `npm run dev`
- **Build & start:** `npm run build && npm start`
- **Tests (Jest):** `npm test`
- **Orphan file cleanup:** `npm run cleanup:orphans` (dry-run) / `npm run cleanup:orphans:apply`
- **Environment (`.env`):** `PORT` (default `3000`), `SYNC_INTERVAL_MINUTES` (default `10`), `STORE_EMAIL_FILES`, `ALLOW_MULTIPLE_INSTANCES`, `OLLAMA_BASE_URL`, `OLLAMA_API_KEY`, `OLLAMA_MAX_TOKENS`, `OLLAMA_NUM_CTX`, `PROVIDER_ANALYSIS`, `MODEL_ANALYSIS`, `PROVIDER_TRANSLATION`, `MODEL_TRANSLATION`, `MISTRAL_API_KEY`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY` / `GOOGLE_API_KEY`.
- **Reset AI analysis for a server:**
  ```bash
  sqlite3 data/server_<name>.db "UPDATE emails SET ai_analyzed = 0, ai_translated = 0, ai_attempts = 0, ai_next_retry_at = NULL;"
  ```

## Project Conventions

- Keep business logic in controllers/services, never in route handlers.
- Instantiate shared controllers/services centrally in `src/container.ts`.
- Use `async/await` for all DB and I/O operations.
- Wrap Express routes in `asyncHandler` and throw `AppError` subclasses from `src/utils/errors.ts`.
- Route all LLM chat calls through `src/services/ollama-manager/model-manager.ts`.
- SQLite DB is the canonical email store; attachments live under `data/<server>/attachments/`.
- Analysis queue and outbox are restart-safe and DB-backed; transient errors use classified retry backoff.

## Integration Points

- **IMAP:** `imapflow`
- **Email Parsing:** `mailparser`
- **SMTP:** `nodemailer`
- **LLM & Workflows:** `@langchain/core`, `@langchain/langgraph`, `@langchain/ollama`, `@langchain/mistralai`, `@langchain/openai`, `@langchain/google-genai`, plus `ollama` (GPU management)
- **HTML Parsing:** `cheerio`
- **DB:** `sqlite3` (WAL mode)
- **Realtime:** `socket.io`
- **Documents & OCR:** `pdf-parse`, `mammoth`, `pdftoppm`, `tesseract`, `ocrmypdf`
