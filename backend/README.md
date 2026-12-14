# Mailwerk – Backend

Node.js-/TypeScript-Backend für **Mailwerk** mit autonomer IMAP-Synchronisation, asynchronem SMTP-Versand (Outbox-Queue), SQLite-Datenhaltung, KI-Analyse & Übersetzung (Ollama / Cloud-LLMs), OCR-Anhangsverarbeitung, Echtzeit-Benachrichtigungen (Socket.IO) und Kontaktverwaltung.

## Features

- **Autonomer IMAP-Sync**: Mehrere Mailserver mit eigenen SQLite-Datenbanken (`data/server_<name>.db`), Ordner-genauer Synchronisation und Echtzeit-Updates via Socket.IO.
- **KI-Pipeline**: Dedizierte Spracherkennung, Kategorisierung, Priorität, Aktions-Erkennung, 2-Satz-Zusammenfassung, HTML-strukturerhaltende Übersetzung und Smart Replies.
- **OCR & Anhangs-Analyse**: Extraktion und Zusammenfassung von Anhängen inkl. OCR-Texterkennung und durchsuchbarer PDF-Erzeugung.
- **Asynchroner Versand & Entwürfe**: Persistente Outbox-Queue mit Retries (`master.db`) sowie Entwurfsverwaltung pro Server.
- **Kontaktliste**: Separate SQLite-Datenbank (`data/contacts.db`) mit automatischer Erfassung gesendeter/empfangener Adressen, `noreply`-Filter und einmaligem Backfill.

## Entwicklung & Build

```bash
# Abhängigkeiten installieren
npm install

# TypeScript kompilieren
npm run build

# Entwicklungsserver mit Hot-Reload
npm run dev

# Produktionsstart
npm start
```

Die API-Dokumentation (Swagger/OpenAPI) ist im laufenden Betrieb unter `/api-docs` erreichbar. Konfiguration erfolgt über Umgebungsvariablen (`.env`, siehe `.env.example` falls vorhanden).

---

## Lizenz / License (Source-Available – Private & Non-Commercial Use Only)

> **Wichtiger Hinweis:** Diese Software ist **kein Open Source** im Sinne der OSI-Definition. Der Quellcode ist öffentlich einsehbar (*source-available*), unterliegt jedoch einer **Fair-Code- / Non-Commercial-Lizenz** (in Anlehnung an die Sustainable Use License von n8n).

### Deutsch – Lizenzvereinbarung

Copyright © 2026 Thomas Minuth. Alle Rechte vorbehalten.

Du darfst diese Software und den Quellcode ausschließlich für **private, persönliche und nicht-kommerzielle Zwecke** (z. B. privates Selbst-Hosting, Lernen, persönliche Produktivität) verwenden, kopieren, anpassen und ausführen, sofern dieser Lizenzhinweis erhalten bleibt.

**Nicht gestattet (ohne ausdrückliche schriftliche Genehmigung des Urhebers):**
- Jegliche **kommerzielle Nutzung**, einschließlich der Nutzung im geschäftlichen, betrieblichen oder gewerblichen Umfeld.
- Der Verkauf, die Weiterlizenzierung, Vermietung oder das Bereitstellen der Software (oder abgeleiteter Werke) als gehosteter Dienst / SaaS für Dritte.
- Das Einbinden in kommerzielle Produkte oder Dienstleistungen.

Für eine kommerzielle Nutzung oder gesonderte Lizenzvereinbarungen kontaktiere bitte den Urheber.

**Haftungsausschluss:** Die Software wird „wie besehen“ (*AS IS*) ohne jegliche ausdrückliche oder stillschweigende Gewährleistung bereitgestellt.

### English – License Agreement

Copyright © 2026 Thomas Minuth. All rights reserved.

This project is **source-available, not OSI-approved open source**, and is inspired by fair-code / sustainable-use licensing models (such as n8n's Sustainable Use License).

You may use, copy, modify, and self-host this software **strictly for personal, private, and non-commercial purposes**, provided that this copyright and license notice is retained in all copies or substantial portions of the software.

**Restrictions (without prior written commercial license from the author):**
- You may **not** use this software for any **commercial purpose**, including internal business operations or commercial deployments.
- You may **not** sell, sublicense, redistribute for a fee, or offer this software (or derivative works) as a hosted service or SaaS to third parties.

For commercial licensing inquiries, please contact the author directly.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED.
