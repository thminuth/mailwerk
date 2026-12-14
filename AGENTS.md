# Mailwerk – Agent Guide

Monorepo for **Mailwerk**, an AI-assisted multi-account email client consisting of an Angular/NG-ZORRO/Electron desktop & web frontend and a Node.js/TypeScript backend.

> **Package-specific rules:** When working inside a sub-package, also follow its local rules:
> - Backend: `backend/.agents/rules/master.md`
> - Frontend: `frontend-angular/.agent/rules/email-guide.md`

## Repository Structure

```text
mailwerk/
├── backend/            # Node.js + Express 5 + TypeScript + SQLite3 + LangChain/LangGraph + Socket.IO
└── frontend-angular/   # Angular 22 (Standalone) + NG-ZORRO 22 + Electron 45 + ngx-socket-io
```

## Architecture Overview

### Backend (`backend/`)
- **Entry & Lifecycle (`src/index.ts`)**: Express 5 HTTP server + Socket.IO (`socket.service.ts`), Swagger UI (`/api-docs`), LAN-only `/health`, single-instance lock (`utils/instance-guard.ts` via `data/.backend-instance.lock`), LLM preloading, autonomous sync scheduler, AI analysis retry ticker, outbox worker, and one-time contact backfill.
- **DI Container (`src/container.ts`)**: Central instantiation of `emailStorage`, `emailImap`, `emailDownloaderController`, `emailSenderController`, `draftController`, and `emailAiController`.
- **Databases (`src/db.ts`, SQLite3 in WAL mode)**:
  - `data/master.db`: `email_servers`, `outbox`
  - `data/contacts.db`: `contacts`, `contact_meta`
  - `data/server_<name>.db`: `emails` (`UNIQUE(message_id, mailbox)`), `attachments`, `drafts`, `ai_analysis`, `attachment_ocr`, `schema_meta`, and mailbox views (`emails_inbox`, `emails_sent`, `emails_trash`, `emails_spam`, `emails_drafts`, `emails_archive`)
- **Autonomous Sync & AI Pipeline**:
  - `services/sync-graph.ts`: LangGraph StateGraph fan-out/fan-in IMAP sync across all configured servers (`SYNC_INTERVAL_MINUTES`, default 10).
  - `services/email-analysis-queue.ts` + `services/analysis-error.ts`: Per-server async AI queue with DB-persisted retry backoff (`ai_attempts`, `ai_next_retry_at`, `ai_eligible`) and `new-emails` Socket.IO event when idle.
  - `services/ollama-manager/model-manager.ts`: Multi-provider LangChain chat client (`ollama`, `mistral`, `openrouter`, `gemini`) with `analyzing` (default `batiai/gemma4-e2b:q4`) and `translation` (default `translategemma:latest`) roles; native `ollama` client handles GPU `ps`/preload/unload.
  - `document-analyzer.ts` + `prompts/analyzer.promptsv3.ts`: Language detection + structured JSON analysis (Group A: `Privat | Geschäftlich`, Group B: `Rechnung | Information | Vertrag | Werbung | Sonstiges`, priority `Hoch | Normal | Niedrig`, action flag/description, 2-sentence German summary) + chunked DOM-preserving HTML/text translation via `cheerio`.
  - **On-Demand AI & OCR**: Smart Replies (`smart-reply.service.ts`), on-demand email & compose translation (`email-ai.controller.ts`, `translation.service.ts`), attachment summaries & OCR (`attachment-summary.service.ts` using `pdf-parse`, `mammoth`, `pdftoppm`, `tesseract` `deu+eng`, `ocrmypdf`).
- **Outbox & Contacts**:
  - `services/outbox.service.ts`: Persistent async SMTP dispatch with retries (max 3) and `outbox-updated` Socket.IO events.
  - `services/contact.service.ts`: Automatic capture of sent/received addresses with `noreply`/`mailer-daemon` filtering and one-time backfill.
- **API Routes**: `/api/client` (drafts + emails/mailboxes/AI/attachments/OCR), `/api/download`, `/api/config`, `/api/email` (send/outbox), `/api/sync` (`/status`), `/api/translate`, `/api/contacts`.

### Frontend (`frontend-angular/`)
- **Stack**: Angular 22 (strictly Standalone Components, no NgModules), NG-ZORRO 22 (`de_DE`), Electron 45 (`main.js`), `ngx-socket-io`, TypeScript 6.
- **Routing (`src/app/app.routes.ts`)**: Lazy-loaded routes with `withHashLocation()` (for Electron `file://` compatibility):
  - `''` → `HomeComponent`
  - `email/:serverId/{inbox,sent,drafts,trash,spam,starred,archive,mailbox}` → `InboxComponent` (unified split-view mailbox with `?m=<mailbox>`)
  - `email/:serverId/compose` → `ComposeComponent`
  - `contacts` → `ContactsComponent`
  - `settings/imap/add` & `settings/imap/:id` → `ImapServerFormComponent`
- **Services (`src/app/services/`)**: `EmailService`, `ImapServerService`, `ContactService`, `SocketNotificationService`, `ThemeService` — all `providedIn: 'root'` using `inject()` and RxJS observables.
- **Security & Email Rendering**: `SafeEmailContentComponent` renders HTML emails inside `ViewEncapsulation.ShadowDom` and opens external links via Electron `shell.openExternal` (with browser fallback).
- **Environments**: `src/environments/environment.ts` (dev) and `src/environments/environment.prod.ts` (prod) define `apiUrl` and `socketUrl`.

## Development & Build Commands

### Backend (`cd backend`)
```bash
npm install
npm run dev                  # Nodemon + ts-node hot-reload
npm run build                # TypeScript compile to dist/
npm start                    # Run compiled dist/index.js
npm test                     # Jest test suite
npm run cleanup:orphans      # Dry-run orphan file cleanup (--apply via cleanup:orphans:apply)
```

### Frontend (`cd frontend-angular`)
```bash
npm install
npm start                    # Angular dev server (http://localhost:4200)
npm run build                # Development build
npm run build:prod           # Production build
npm test                     # Karma/Jasmine unit tests
npm run electron:dev         # Angular dev server + Electron desktop shell
npm run electron:build       # Production build + launch Electron
npm run electron:dist        # Package Electron desktop app
```

## Key Environment Variables (`backend/.env`)

- **Server & Sync**: `PORT` (default `3000`), `SYNC_INTERVAL_MINUTES` (default `10`), `STORE_EMAIL_FILES` (`true`/`false`), `ALLOW_MULTIPLE_INSTANCES` (`1` to disable instance lock)
- **LLM Configuration**: `OLLAMA_BASE_URL`, `OLLAMA_API_KEY`, `OLLAMA_MAX_TOKENS`, `OLLAMA_NUM_CTX`, `PROVIDER_ANALYSIS`, `MODEL_ANALYSIS`, `PROVIDER_TRANSLATION`, `MODEL_TRANSLATION`, `MISTRAL_API_KEY`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY` / `GOOGLE_API_KEY`

## Cross-Cutting Conventions

- **Scope Discipline**: Only modify code directly related to the user's request; avoid unsolicited refactors or deletions.
- **Backend**: Keep route handlers thin with `asyncHandler`, throw `AppError` subclasses (`src/utils/errors.ts`), wire shared instances in `src/container.ts`, and route all LLM chat calls through `model-manager.ts`.
- **Frontend**: Use `standalone: true` components, `ChangeDetectionStrategy.OnPush`, native template control flow (`@if`, `@for`, `@switch`), `inject()` in services, strict TypeScript (no `any`), and explicit NG-ZORRO icon registration in `src/app/app.config.ts`.
