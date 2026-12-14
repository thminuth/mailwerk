import fs from "fs";
import path from "path";
import sqlite3 from "sqlite3";
import dbManager from "../db";
import { AppError, BadRequestError, NotFoundError } from "../utils/errors";

export interface Contact {
  id: number;
  email: string;
  name: string;
  source: string;
  use_count: number;
  last_used_at: string;
}

export interface ParsedContactInput {
  email: string;
  name: string;
}

const IGNORED_LOCAL_PATTERNS = [
  /(^|[-_.+])no[-_.]?reply($|[-_.+])/i,
  /(^|[-_.+])do[-_.]?not[-_.]?reply($|[-_.+])/i,
  /^mailer-daemon$/i,
  /^postmaster$/i,
  /^bounce[s]?(\+.*)?$/i,
];

const SIMPLE_EMAIL_REGEX = /^[^\s@<>,"']+@[^\s@<>,"']+\.[^\s@<>,"']{2,}$/;

export class ContactService {
  normalizeEmail(raw?: string | null): string | null {
    if (!raw || typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const bracketMatch = trimmed.match(/<([^<>]+)>/);
    const candidate = (bracketMatch?.[1] ?? trimmed).trim().toLowerCase();
    if (!SIMPLE_EMAIL_REGEX.test(candidate)) return null;
    return candidate;
  }

  cleanName(raw?: string | null, email?: string): string {
    if (!raw || typeof raw !== "string") return "";
    const cleaned = raw.replace(/^["'\s]+|["'\s]+$/g, "").replace(/\s+/g, " ").trim();
    if (!cleaned) return "";
    if (email && cleaned.toLowerCase() === email.toLowerCase()) return "";
    return cleaned;
  }

  isIgnoredAutoAddress(email: string): boolean {
    const localPart = email.split("@")[0] || "";
    return IGNORED_LOCAL_PATTERNS.some((pattern) => pattern.test(localPart));
  }

  parseAddressList(raw: unknown): ParsedContactInput[] {
    if (!raw) return [];

    // Already an array of strings or { name, address } objects
    if (Array.isArray(raw)) {
      const result: ParsedContactInput[] = [];
      for (const entry of raw) {
        if (typeof entry === "string") {
          result.push(...this.parseAddressList(entry));
        } else if (entry && typeof entry === "object") {
          const obj = entry as { name?: string; address?: string; email?: string };
          const email = this.normalizeEmail(obj.address || obj.email);
          if (email) {
            result.push({ email, name: this.cleanName(obj.name, email) });
          }
        }
      }
      return result;
    }

    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (!trimmed) return [];

      // Try JSON array first (e.g. to_address stored in server_*.db)
      if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
        try {
          const parsed = JSON.parse(trimmed);
          return this.parseAddressList(Array.isArray(parsed) ? parsed : [parsed]);
        } catch {
          // Fall through to plain string parsing
        }
      }

      const parts = trimmed.split(/[,;]+/);
      const result: ParsedContactInput[] = [];
      for (const part of parts) {
        const piece = part.trim();
        if (!piece) continue;
        const email = this.normalizeEmail(piece);
        if (!email) continue;
        const bracketIdx = piece.indexOf("<");
        const rawName = bracketIdx > 0 ? piece.slice(0, bracketIdx) : "";
        result.push({ email, name: this.cleanName(rawName, email) });
      }
      return result;
    }

    return [];
  }

  async upsertAutoContact(
    rawEmail: string,
    rawName: string | undefined,
    source: "received" | "sent"
  ): Promise<boolean> {
    const email = this.normalizeEmail(rawEmail);
    if (!email || this.isIgnoredAutoAddress(email)) return false;

    const name = this.cleanName(rawName, email);
    const db = dbManager.getContactsDb();

    return new Promise((resolve) => {
      db.run(
        `INSERT INTO contacts (email, name, source, use_count, last_used_at)
         VALUES (?, ?, ?, 1, CURRENT_TIMESTAMP)
         ON CONFLICT(email) DO UPDATE SET
           name = CASE WHEN TRIM(COALESCE(contacts.name, '')) = '' AND TRIM(excluded.name) != '' THEN excluded.name ELSE contacts.name END,
           use_count = contacts.use_count + 1,
           last_used_at = CURRENT_TIMESTAMP`,
        [email, name, source],
        (err: Error | null) => {
          if (err) {
            console.warn(`[Contacts] Failed auto-upsert for ${email}:`, err.message);
            resolve(false);
          } else {
            resolve(true);
          }
        }
      );
    });
  }

  async captureFromEmail(data: {
    from?: string;
    fromName?: string;
    to?: unknown;
    cc?: unknown;
    bcc?: unknown;
    mailbox?: string;
    source: "received" | "sent";
  }): Promise<void> {
    try {
      const mailboxLower = (data.mailbox || "").toLowerCase();
      const isSentMailbox =
        data.source === "sent" ||
        mailboxLower.includes("sent") ||
        mailboxLower.includes("gesendet") ||
        mailboxLower.includes("inviata");

      if (!isSentMailbox && data.from) {
        await this.upsertAutoContact(data.from, data.fromName, "received");
      }

      const recipients = [
        ...this.parseAddressList(data.to),
        ...this.parseAddressList(data.cc),
        ...this.parseAddressList(data.bcc),
      ];
      const recSource: "received" | "sent" = isSentMailbox ? "sent" : "received";
      for (const rec of recipients) {
        await this.upsertAutoContact(rec.email, rec.name, recSource);
      }
    } catch (err) {
      console.warn("[Contacts] Error capturing contacts from email:", err);
    }
  }

  async listContacts(query?: string, limit = 100): Promise<Contact[]> {
    const db = dbManager.getContactsDb();
    const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));
    const q = (query || "").trim();

    if (q) {
      const like = `%${q}%`;
      return new Promise((resolve, reject) => {
        db.all(
          `SELECT id, email, name, source, use_count, last_used_at
           FROM contacts
           WHERE email LIKE ? OR name LIKE ?
           ORDER BY use_count DESC, last_used_at DESC, name ASC
           LIMIT ?`,
          [like, like, safeLimit],
          (err: Error | null, rows: Contact[]) => {
            if (err) reject(err);
            else resolve(rows || []);
          }
        );
      });
    }

    return new Promise((resolve, reject) => {
      db.all(
        `SELECT id, email, name, source, use_count, last_used_at
         FROM contacts
         ORDER BY use_count DESC, last_used_at DESC, name ASC
         LIMIT ?`,
        [safeLimit],
        (err: Error | null, rows: Contact[]) => {
          if (err) reject(err);
          else resolve(rows || []);
        }
      );
    });
  }

  async getContactById(id: number): Promise<Contact | null> {
    const db = dbManager.getContactsDb();
    return new Promise((resolve, reject) => {
      db.get(
        `SELECT id, email, name, source, use_count, last_used_at FROM contacts WHERE id = ?`,
        [id],
        (err: Error | null, row: Contact | undefined) => {
          if (err) reject(err);
          else resolve(row || null);
        }
      );
    });
  }

  async createContact(rawEmail: string, rawName?: string): Promise<Contact> {
    const email = this.normalizeEmail(rawEmail);
    if (!email) {
      throw new BadRequestError("Bitte eine gültige E-Mail-Adresse angeben.");
    }
    const name = this.cleanName(rawName, email);
    const db = dbManager.getContactsDb();

    const id = await new Promise<number>((resolve, reject) => {
      db.run(
        `INSERT INTO contacts (email, name, source, use_count, last_used_at)
         VALUES (?, ?, 'manual', 1, CURRENT_TIMESTAMP)`,
        [email, name],
        function (this: { lastID: number }, err: any) {
          if (err) {
            if (err.code === "SQLITE_CONSTRAINT") {
              reject(new AppError("Diese E-Mail-Adresse ist bereits in der Kontaktliste vorhanden.", 409));
            } else {
              reject(err);
            }
          } else {
            resolve(this.lastID);
          }
        }
      );
    });

    const created = await this.getContactById(id);
    if (!created) throw new AppError("Kontakt konnte nicht geladen werden.", 500);
    return created;
  }

  async updateContact(id: number, rawEmail: string, rawName?: string): Promise<Contact> {
    const existing = await this.getContactById(id);
    if (!existing) {
      throw new NotFoundError("Kontakt");
    }
    const email = this.normalizeEmail(rawEmail);
    if (!email) {
      throw new BadRequestError("Bitte eine gültige E-Mail-Adresse angeben.");
    }
    const name = this.cleanName(rawName, email);
    const db = dbManager.getContactsDb();

    await new Promise<void>((resolve, reject) => {
      db.run(
        `UPDATE contacts SET email = ?, name = ?, source = 'manual' WHERE id = ?`,
        [email, name, id],
        (err: any) => {
          if (err) {
            if (err.code === "SQLITE_CONSTRAINT") {
              reject(new AppError("Diese E-Mail-Adresse existiert bereits bei einem anderen Kontakt.", 409));
            } else {
              reject(err);
            }
          } else {
            resolve();
          }
        }
      );
    });

    const updated = await this.getContactById(id);
    if (!updated) throw new NotFoundError("Kontakt");
    return updated;
  }

  async deleteContact(id: number): Promise<boolean> {
    const db = dbManager.getContactsDb();
    return new Promise((resolve, reject) => {
      db.run(
        `DELETE FROM contacts WHERE id = ?`,
        [id],
        function (this: { changes: number }, err: Error | null) {
          if (err) reject(err);
          else resolve(this.changes > 0);
        }
      );
    });
  }

  private async getMeta(key: string): Promise<string | null> {
    const db = dbManager.getContactsDb();
    return new Promise((resolve) => {
      db.get(
        `SELECT value FROM contact_meta WHERE key = ?`,
        [key],
        (err: Error | null, row?: { value: string }) => {
          if (err || !row) resolve(null);
          else resolve(row.value);
        }
      );
    });
  }

  private async setMeta(key: string, value: string): Promise<void> {
    const db = dbManager.getContactsDb();
    return new Promise((resolve) => {
      db.run(
        `INSERT INTO contact_meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        [key, value],
        () => resolve()
      );
    });
  }

  /**
   * One-time backfill of contacts from all existing server_*.db databases.
   * Skips automatically once completed unless force=true is passed.
   */
  async backfillFromExistingDatabases(force = false): Promise<{
    scannedServers: number;
    imported: number;
    skipped: boolean;
  }> {
    if (!force) {
      const done = await this.getMeta("initial_backfill_done");
      if (done === "1") {
        return { scannedServers: 0, imported: 0, skipped: true };
      }
    }

    const dataDir = path.join(process.cwd(), "data");
    if (!fs.existsSync(dataDir)) {
      await this.setMeta("initial_backfill_done", "1");
      return { scannedServers: 0, imported: 0, skipped: false };
    }

    const dbFiles = fs
      .readdirSync(dataDir)
      .filter((f) => f.startsWith("server_") && f.endsWith(".db"));

    // Aggregate per normalized email first so we write efficiently in one pass
    const aggregated = new Map<string, { name: string; count: number; source: "received" | "sent" }>();

    const record = (rawEmail?: string | null, rawName?: string | null, source: "received" | "sent" = "received") => {
      const email = this.normalizeEmail(rawEmail);
      if (!email || this.isIgnoredAutoAddress(email)) return;
      const name = this.cleanName(rawName, email);
      const prev = aggregated.get(email);
      if (prev) {
        prev.count += 1;
        if (!prev.name && name) prev.name = name;
        if (source === "sent") prev.source = "sent";
      } else {
        aggregated.set(email, { name, count: 1, source });
      }
    };

    let scannedServers = 0;
    for (const file of dbFiles) {
      const fullPath = path.join(dataDir, file);
      try {
        const rows = await new Promise<
          { from_address?: string; from_name?: string; to_address?: string; cc_address?: string; mailbox?: string }[]
        >((resolve) => {
          const sdb = new sqlite3.Database(fullPath, (openErr) => {
            if (openErr) {
              resolve([]);
              return;
            }
            // busyTimeout instead of OPEN_READONLY: a read-only connection
            // cannot read a WAL-mode database, and the backfill runs while the
            // sync/migration may hold a lock.
            sdb.configure("busyTimeout", 5000);
            sdb.all(
              `SELECT from_address, from_name, to_address, cc_address, mailbox FROM emails`,
              (err, res: any[]) => {
                sdb.close();
                if (err) resolve([]);
                else resolve(res || []);
              }
            );
          });
        });
        scannedServers++;
        for (const row of rows) {
          const mb = (row.mailbox || "").toLowerCase();
          const isSent = mb.includes("sent") || mb.includes("gesendet") || mb.includes("inviata");
          if (!isSent && row.from_address) {
            record(row.from_address, row.from_name, "received");
          }
          const recSource: "received" | "sent" = isSent ? "sent" : "received";
          for (const rec of [
            ...this.parseAddressList(row.to_address),
            ...this.parseAddressList(row.cc_address),
          ]) {
            record(rec.email, rec.name, recSource);
          }
        }
      } catch (err) {
        console.warn(`[Contacts] Backfill skipped ${file}:`, err);
      }
    }

    const contactsDb = dbManager.getContactsDb();
    let imported = 0;
    await new Promise<void>((resolve) => {
      contactsDb.serialize(() => {
        contactsDb.run("BEGIN TRANSACTION");
        const stmt = contactsDb.prepare(
          `INSERT INTO contacts (email, name, source, use_count, last_used_at)
           VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
           ON CONFLICT(email) DO UPDATE SET
             name = CASE WHEN TRIM(COALESCE(contacts.name, '')) = '' AND TRIM(excluded.name) != '' THEN excluded.name ELSE contacts.name END,
             use_count = MAX(contacts.use_count, excluded.use_count)`
        );
        for (const [email, info] of aggregated.entries()) {
          stmt.run(email, info.name, info.source, info.count);
          imported++;
        }
        stmt.finalize(() => {
          contactsDb.run("COMMIT", () => resolve());
        });
      });
    });

    await this.setMeta("initial_backfill_done", "1");
    console.log(`[Contacts] Backfill abgeschlossen: ${imported} Kontakte aus ${scannedServers} Server-DB(s) übernommen.`);
    return { scannedServers, imported, skipped: false };
  }
}

export const contactService = new ContactService();
