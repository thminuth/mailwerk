---
trigger: always_on
---

# Mailwerk Frontend Instructions

## Most Important
Do only what you are explicitly asked for. Never remove or refactor code without asking. Keep answers short, start each answer with `CLIENT`, and avoid long explanations of errors or corrections.

## Project Overview

- **Framework**: Angular 22 (strictly Standalone Components, Zone.js with event coalescing)
- **UI**: NG-ZORRO 22 (`ng-zorro-antd`, German locale `de_DE`)
- **Desktop Shell**: Electron 45 (`main.js`)
- **Realtime**: Socket.IO (`ngx-socket-io`)
- **Language**: TypeScript 6

## Architecture & Structure

- **Pages (`src/app/pages/`)**:
  - `home/home.component.ts` – Entry route (`''`).
  - `inbox/inbox.component.ts` + `inbox.routes.ts` – Unified split-view mailbox page reused across `/email/:serverId/{inbox,sent,drafts,trash,spam,starred,archive,mailbox}` (with `?m=<mailbox>`). Handles date grouping, quick filters (*Ungelesen*, *Stern*, *Aktion*, *Anhänge*), bulk actions, keyboard shortcuts, AI badges/summary/priority, on-demand translation, Smart Replies, attachment summaries, and OCR preview/PDF download.
  - `compose/compose.component.ts` – `/email/:serverId/compose` – Rich-text editor, CC/BCC, contact autocomplete, drag-&-drop attachments, local drafts, AI multi-language translation while composing, async SMTP dispatch via outbox.
  - `contacts/contacts.component.ts` – `/contacts` – Contact list CRUD and search.
  - `settings/imap-server-form/` + `settings.routes.ts` – `/settings/imap/add` and `/settings/imap/:id` for IMAP/SMTP account configuration.
- **Shared Components (`src/app/shared/`)**:
  - `safe-email-content/safe-email-content.component.ts` – Renders HTML email bodies inside `ViewEncapsulation.ShadowDom` and opens external `http(s):`/`mailto:` links via Electron `shell.openExternal` (with browser `window.open` fallback).
- **Services (`src/app/services/`)**: All `providedIn: 'root'`, using `inject()` and RxJS `Observable<T>`/`BehaviorSubject`:
  - `email.service.ts` – Central email/AI/draft/outbox/sync API calls, sync status polling, mailbox cache, refresh trigger, and new-arrival indicators.
  - `imap-server.service.ts` – Mail server account configuration CRUD.
  - `contact.service.ts` – Contact management and recipient autocomplete.
  - `socket-notification.service.ts` – Listens to `new-emails` and `outbox-updated` Socket.IO events, refreshes views, marks new arrivals, and displays NG-ZORRO notifications.
  - `theme.service.ts` – Persists list density (`compact` | `comfortable`) in `localStorage`.
- **Pipes (`src/app/pipes/`)**: `email-format.pipe.ts`, `highlight.pipe.ts`.
- **Interfaces (`src/app/interfaces/`)**: Strict TypeScript models in `email.interface.ts` and `contact.interface.ts` (plus Electron typings in `src/types/electron.d.ts`).
- **Routing (`src/app/app.routes.ts`)**: Centralized lazy loading (`loadComponent` / `loadChildren`) with `withHashLocation()` (required for Electron `file://` builds).
- **No NgModules**: Never create or use `NgModule` files. Use standalone components and `provide*` functions in `src/app/app.config.ts`.

## UI & Styling

- **NG-ZORRO**: Use NG-ZORRO components for UI elements. Register every icon explicitly in `src/app/app.config.ts` (imported from `@ant-design/icons-angular/icons`). Missing icon registrations render empty boxes.
- **Global Styles**: Configured in `angular.json`: `ng-zorro-antd.min.css` → `src/styles.css`. Prefer NG-ZORRO styles over heavy custom CSS.

## Project Conventions & Patterns

- **Components**:
  - `standalone: true` only.
  - Prefer `ChangeDetectionStrategy.OnPush`.
  - Use `@Input()` / `@Output()` decorators consistently with existing components (avoid mixing signals unless requested).
- **Templates**:
  - Keep templates simple; no arrow functions or implicit globals (`new Date()`).
  - Use native control flow (`@if`, `@for`, `@switch`) exclusively — do not use `*ngIf`, `*ngFor`, or `*ngSwitch`.
  - Use the `async` pipe for observables.
  - Prefer `[class.active]="..."` bindings over `ngClass`.
- **Services & Typing**:
  - Single-responsibility services with `providedIn: 'root'` and `inject()`.
  - Strict typing — avoid `any`.
  - No direct DOM manipulation outside encapsulated components (use Angular and NG-ZORRO APIs).
  - Use `forkJoin` for parallel bulk API actions.

## Data & API Patterns

- **Environments**: `environment.apiUrl` and `environment.socketUrl` in `src/environments/environment.ts` (dev) and `src/environments/environment.prod.ts` (prod).
- **Realtime**: `SocketNotificationService` is eagerly injected in `AppComponent` so `new-emails` and `outbox-updated` listeners are active from startup.

## Developer Workflow

- **Web dev server:** `npm start` (`ng serve`, `http://localhost:4200`)
- **Build:** `npm run build` / `npm run build:prod`
- **Tests:** `npm test` (Karma/Jasmine)
- **Electron dev:** `npm run electron:dev`
- **Electron production build / package:** `npm run electron:build`, `npm run electron:pack`, `npm run electron:dist`
- **Scaffold:** `ng generate component <name> --standalone`
