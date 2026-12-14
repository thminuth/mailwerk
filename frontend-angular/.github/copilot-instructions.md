# Mailwerk Frontend Copilot Instructions

## Project Overview

- **Framework**: Angular 22 (strictly Standalone Components)
- **UI**: NG-ZORRO 22 (Ant Design for Angular, locale `de_DE`)
- **Desktop**: Electron 45 (`main.js`)
- **Realtime**: Socket.IO (`ngx-socket-io`)
- **Language**: TypeScript 6

## Architecture & Structure

- **Pages (`src/app/pages/`)**: Feature folders with lazy-loaded components/routes (`home`, `inbox`, `compose`, `contacts`, `settings`). `InboxComponent` is the unified split-view mailbox component used for all mailbox routes (`/email/:serverId/{inbox,sent,drafts,trash,spam,starred,archive,mailbox}`).
- **Shared (`src/app/shared/`)**: `SafeEmailContentComponent` renders HTML emails inside `ViewEncapsulation.ShadowDom` and routes external links to Electron `shell.openExternal` or `window.open`.
- **Services (`src/app/services/`)**: Singleton services (`providedIn: 'root'`, `inject()`) returning `Observable<T>` (`email.service.ts`, `imap-server.service.ts`, `contact.service.ts`, `socket-notification.service.ts`, `theme.service.ts`).
- **Interfaces (`src/app/interfaces/`)**: Strictly typed models in `email.interface.ts` and `contact.interface.ts`.
- **Routing (`src/app/app.routes.ts`)**: Centralized lazy loading with `withHashLocation()` for Electron compatibility.
- **No NgModules**: Use standalone components and `provide*` providers in `src/app/app.config.ts`.

## UI & Styling

- **NG-ZORRO**: Use NG-ZORRO components for UI elements. Register all icons explicitly in `src/app/app.config.ts` from `@ant-design/icons-angular/icons`.
- **Global Styles**: Load order in `angular.json` is `ng-zorro-antd.min.css` → `src/styles.css`.

## Data & API Patterns

- **API & Socket Base**: Configured via `environment.apiUrl` and `environment.socketUrl` in `src/environments/environment.ts` and `src/environments/environment.prod.ts`.
- **EmailService**: Centralizes email, mailbox, AI, attachment/OCR, draft, outbox, and sync status API calls.
- **Realtime**: `SocketNotificationService` handles `new-emails` and `outbox-updated` events and triggers refreshes.

## Component Patterns

- **Standalone**: All components are `standalone: true`, prefer `ChangeDetectionStrategy.OnPush`, and use `@Input()` / `@Output()`.
- **Templates**: Use native control flow (`@if`, `@for`, `@switch`), `async` pipe, and `[class.*]` bindings.
- **Bulk Actions**: Use `forkJoin` for parallel API calls.

## Developer Workflow

- **Start Dev Server**: `npm start` (`ng serve`)
- **Build**: `npm run build` / `npm run build:prod`
- **Electron**: `npm run electron:dev`, `npm run electron:build`, `npm run electron:dist`
- **Test**: `npm test` (Karma/Jasmine)
- **Scaffold**: `ng generate component <name> --standalone`

## Project-Specific Conventions

- **No direct DOM manipulation** outside encapsulated components—use Angular and NG-ZORRO APIs.
- **No `any`**—strictly type all data models and API payloads.
- **Icons must be registered** in `src/app/app.config.ts`.
- **Prefer NG-ZORRO styles** over custom CSS.
