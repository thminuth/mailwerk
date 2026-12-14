# Mailwerk – Frontend

Moderner E-Mail-Client (Angular + NG-ZORRO + Electron) mit KI-gestützter E-Mail-Analyse, automatischer Übersetzung, OCR-Anhangsauswertung, Antwortvorschlägen und integrierter Kontaktliste.

## Features

- **Multi-Account-Verwaltung**: Verwaltung mehrerer IMAP-/SMTP-Konten über eine übersichtliche Seitenleiste mit Status-Indikatoren für neue (grün) und ungelesene (blau) E-Mails.
- **Split-View & Tastatursteuerung**: Größenverstellbare Listen-/Detailansicht, Datums-Gruppierung, Schnellfilter (*Ungelesen*, *Stern*, *Aktion*, *Anhänge*), Sammelaktionen und Tastaturkürzel (`?`).
- **KI-Funktionen**: Automatische Kategorisierung, Priorisierung, Zusammenfassung, Aktions-Erkennung, On-Demand-Übersetzung und Smart Replies.
- **Anhänge & OCR**: Vorschau von KI-Zusammenfassungen für Anhänge, Anzeige extrahierter OCR-Texte und Download durchsuchbarer OCR-PDFs.
- **Verfassen & Kontakte**: Rich-Text-Editor mit CC/BCC, Drag-&-Drop-Anhängen, Entwürfen, KI-Übersetzung beim Verfassen sowie automatischer Kontaktliste mit Empfänger-Autocomplete.

## Entwicklung & Build

```bash
# Abhängigkeiten installieren
npm install

# Lokaler Entwicklungsserver (http://localhost:4200)
npm start

# Produktions-Build
npm run build:prod

# Electron-Desktop-App starten
npm run electron:dev
```

Die API- und Socket-URL wird über `src/environments/environment.ts` bzw. `src/environments/environment.prod.ts` konfiguriert.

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
