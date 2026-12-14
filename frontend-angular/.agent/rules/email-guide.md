---
trigger: always_on
---

# EmailClientNgz Instructions

## most important. do only that what you ask for. do not thinks like removing code without asking. keep your answers short and start each answer with "CLIENT". no long explaining of errors or corrections.
## Project Overview

- **Framework**: Angular 21+ (strictly Standalone Components)
- **UI**: NG-ZORRO (Ant Design for Angular)
- **Styling**: NG-ZORRO styles
- **Language**: TypeScript

## Architecture & Structure

- **Pages**: Each feature (e.g., inbox, sent) is a folder in `src/app/pages/<feature>/` with its own `<feature>.routes.ts` for lazy loading. See [src/app/pages/inbox/inbox.routes.ts](src/app/pages/inbox/inbox.routes.ts).
- **Services**: API/data logic in [src/app/services/](src/app/services/). All services use `providedIn: 'root'` and return `Observable<T>`.
- **Interfaces**: All data models are in [src/app/interfaces/](src/app/interfaces/). Strict typing is enforced (see [email.interface.ts](src/app/interfaces/email.interface.ts)).
- **Routing**: Centralized in [src/app/app.routes.ts](src/app/app.routes.ts) using `loadChildren` for feature modules.
- **No NgModules**: Do not create or use `NgModule` files. Use standalone components and `provide*` functions only.

## UI & Styling

- **NG-ZORRO**: Use NG-ZORRO components for all UI elements. Register icons in [src/app/app.config.ts](src/app/app.config.ts) or [icons-provider.ts](src/app/icons-provider.ts). Icons are NOT auto-loaded—add new icons to the `icons` array and import from `@ant-design/icons-angular/icons`.
- **Global Styles**: Style load order is: `ng-zorro-antd.min.css` → `styles.css` → `app.css` (see [angular.json](angular.json)).

## Data & API Patterns

- **API Base**: All endpoints are relative to `environment.apiUrl` (see [src/environments/environment.ts](src/environments/environment.ts)).
- **EmailService**: Centralizes all email-related API calls (see [email.service.ts](src/app/services/email.service.ts)).
  - Example: `getInboxEmails`, `getSentEmails`, `moveToArchive`, `moveToTrash`, etc.
- **State**: Components fetch data via services and manage local state (see [inbox.component.ts](src/app/pages/inbox/inbox.component.ts)).

## Component Patterns

- **Standalone**: All components are `standalone: true` and import dependencies directly in the `imports` array.
- **Feature Example**: [InboxComponent](src/app/pages/inbox/inbox.component.ts) and [SentComponent](src/app/pages/sent/sent.component.ts) show best practices for data fetching, selection, and bulk actions.
- **Bulk Actions**: Use `forkJoin` for parallel API calls (see `archiveSelectedEmails`, `deleteSelectedEmails`).
## 🧩 Project Conventions & Patterns
- **Components**:
  - **Standalone Only**: All new components must be `standalone: true`.
  - **Change Detection**: Prefer `ChangeDetectionStrategy.OnPush`.
  - **Inputs/Outputs**: Use standard decorators `@Input()` and `@Output()` (Avoid Signals).
- **Templates**:
  - Keep templates simple and avoid complex logic.
  - Do not use *ngIf, *ngFor, *ngSwitch. Use native control flow (@if, @for, @switch) exclusively.
  - Use the async pipe to handle observables.
  - Do not assume globals like (`new Date()`) are available.
  - Do not write arrow functions in templates (they are not supported).
  - Use `class` bindings over `ngClass` (e.g., `[class.active]="isActive"`).
- **Services**:
  - Design services around a single responsibility.
  - Use the `providedIn: 'root'` option for singleton services.
  - Use the `inject()` function instead of constructor injection.

## Developer Workflow

- **Start Dev Server**: `ng serve` or `npm start`
- **Build**: `ng build` (output: `dist/email-client-ngz`)
- **Test**: `ng test` (Karma/Jasmine)
- **Scaffold**: Use Angular CLI for new components/routes: `ng generate component <name> --standalone`

## Project-Specific Conventions

- **No direct DOM manipulation**—use Angular and NG-ZORRO APIs only.
- **No use of `any`**—all data must be strictly typed.
- **Icons must be registered**—missing icon registration will render empty boxes.
- **Avoid custom CSS**—prefer NGZorro styles.

## Integration Points

- **API**: All backend calls go through `EmailService` and are based on `environment.apiUrl`.
- **Icons**: All icons must be explicitly imported and registered.
- **Routing**: All navigation is via Angular Router with lazy loading.

## Key Files & Examples

- [src/app/pages/inbox/inbox.component.ts](src/app/pages/inbox/inbox.component.ts): Standalone component, data fetching, selection, bulk actions
- [src/app/services/email.service.ts](src/app/services/email.service.ts): API patterns
- [src/app/interfaces/email.interface.ts](src/app/interfaces/email.interface.ts): Data models
- [src/app/app.config.ts](src/app/app.config.ts): Icon registration, providers

---

If any section is unclear or incomplete, please provide feedback for further refinement.