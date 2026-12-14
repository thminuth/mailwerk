import fs from "fs";
import path from "path";
import sqlite3 from "sqlite3";

export class DatabaseManager {
  private masterDb: sqlite3.Database | null = null;
  private contactsDb: sqlite3.Database | null = null;
  private serverDbs: Map<string, sqlite3.Database> = new Map();
  /** In-flight DB opens per server — prevents parallel duplicate connections (SQLITE_BUSY). */
  private serverDbInit: Map<string, Promise<sqlite3.Database>> = new Map();
  private dataDir: string;

  constructor() {
    this.dataDir = path.join(process.cwd(), "data");
    this.ensureDataDir();
    this.initMasterDb();
    this.initContactsDb();
  }

  /**
   * Applies concurrency settings to every connection:
   * - busyTimeout: wait up to 5s for locks instead of failing with SQLITE_BUSY
   * - WAL journal: readers no longer block the writer (sync + analysis + API)
   */
  private configureSqlite(db: sqlite3.Database, label: string): void {
    db.configure("busyTimeout", 5000);
    db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;", (err: Error | null) => {
      if (err) {
        console.warn(`[DB] Could not enable WAL for ${label}:`, err.message);
      }
    });
  }

  private ensureDataDir() {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }
  }

  public getMasterDb(): sqlite3.Database {
    if (!this.masterDb) {
      throw new Error("Master database not initialized");
    }
    return this.masterDb;
  }

  public getContactsDb(): sqlite3.Database {
    if (!this.contactsDb) {
      this.initContactsDb();
    }
    return this.contactsDb!;
  }

  private initContactsDb() {
    const dbPath = path.join(this.dataDir, "contacts.db");
    this.contactsDb = new sqlite3.Database(dbPath);
    this.configureSqlite(this.contactsDb, "contacts");
    this.contactsDb.serialize(() => {
      this.contactsDb!.run(`CREATE TABLE IF NOT EXISTS contacts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            email TEXT UNIQUE NOT NULL,
            name TEXT DEFAULT '',
            source TEXT DEFAULT 'auto',
            use_count INTEGER DEFAULT 1,
            last_used_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`);
      this.contactsDb!.run(`CREATE INDEX IF NOT EXISTS idx_contacts_email ON contacts(email)`);
      this.contactsDb!.run(`CREATE TABLE IF NOT EXISTS contact_meta (
            key TEXT PRIMARY KEY,
            value TEXT
        )`);
    });
  }

  public async getServerDb(serverName: string): Promise<sqlite3.Database> {
    const cached = this.serverDbs.get(serverName);
    if (cached) {
      return cached;
    }

    // Deduplicate concurrent opens: without this, two callers (sync scheduler,
    // API request, queue) could open the same file twice while the migration
    // runs and hit SQLITE_BUSY on each other.
    const pending = this.serverDbInit.get(serverName);
    if (pending) {
      return pending;
    }

    const initPromise = this.openServerDb(serverName);
    this.serverDbInit.set(serverName, initPromise);
    try {
      return await initPromise;
    } finally {
      this.serverDbInit.delete(serverName);
    }
  }

  private openServerDb(serverName: string): Promise<sqlite3.Database> {
    return new Promise((resolve, reject) => {
      const dbPath = path.join(this.dataDir, `server_${serverName}.db`);
      const db = new sqlite3.Database(dbPath, (err) => {
        if (err) {
          console.error(`Error opening database for server ${serverName}:`, err);
          reject(err);
          return;
        }
        this.configureSqlite(db, `server_${serverName}`);
        this.initServerDbSchema(db)
          .then(() => {
            this.serverDbs.set(serverName, db);
            resolve(db);
          })
          .catch((initErr) => {
            console.error(`Error initializing database for server ${serverName}:`, initErr);
            db.close();
            reject(initErr);
          });
      });
    });
  }

  public async deleteServerDb(serverName: string): Promise<void> {
    this.serverDbInit.delete(serverName);
    if (this.serverDbs.has(serverName)) {
      const db = this.serverDbs.get(serverName)!;
      await new Promise<void>((resolve, reject) => {
        db.close((err) => {
          if (err) reject(err);
          else resolve();
        });
      });
      this.serverDbs.delete(serverName);
    }

    const dbPath = path.join(this.dataDir, `server_${serverName}.db`);
    if (fs.existsSync(dbPath)) {
      fs.unlinkSync(dbPath);
    }
  }

  private initMasterDb() {
    const dbPath = path.join(this.dataDir, "master.db");
    this.masterDb = new sqlite3.Database(dbPath);
    this.configureSqlite(this.masterDb, "master");

    this.masterDb.serialize(() => {
      // Email Servers table
      this.masterDb!.run(`CREATE TABLE IF NOT EXISTS email_servers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT UNIQUE,
            host TEXT,
            port INTEGER,
            user TEXT,
            password TEXT,
            secure INTEGER DEFAULT 1,
            is_default INTEGER DEFAULT 0,
            smtp_host TEXT,
            smtp_port INTEGER,
            smtp_user TEXT,
            smtp_password TEXT,
            smtp_secure INTEGER DEFAULT 1,
            mailboxes TEXT,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`);

      // Migration: Add mailboxes column if it doesn't exist
      this.masterDb!.run(`ALTER TABLE email_servers ADD COLUMN mailboxes TEXT`, (err) => {
        // Ignore error if column already exists
      });

      // Outbox queue table (asynchronous SMTP dispatch with retries)
      this.masterDb!.run(`CREATE TABLE IF NOT EXISTS outbox (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            server_name TEXT,
            from_address TEXT,
            to_address TEXT,
            cc_address TEXT,
            bcc_address TEXT,
            subject TEXT,
            content TEXT,
            html_content TEXT,
            original_content TEXT,
            translation_language TEXT,
            sent_content TEXT,
            attachment_paths TEXT,
            status TEXT DEFAULT 'pending',
            attempts INTEGER DEFAULT 0,
            next_attempt_at INTEGER,
            last_error TEXT,
            message_id TEXT,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            sent_at TIMESTAMP
        )`);

      // Migrations for existing databases
      this.masterDb!.run(`ALTER TABLE outbox ADD COLUMN original_content TEXT`, () => {});
      this.masterDb!.run(`ALTER TABLE outbox ADD COLUMN translation_language TEXT`, () => {});
      this.masterDb!.run(`ALTER TABLE outbox ADD COLUMN sent_content TEXT`, () => {});
    });
  }

  private async initServerDbSchema(db: sqlite3.Database): Promise<void> {
    return new Promise((resolve, reject) => {
      db.serialize(() => {
        // 1. Define the full table structure for consistent creation/migration
        const emailTableSchema = `
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            message_id TEXT,
            uid INTEGER,
            from_address TEXT,
            from_name TEXT,
            to_address TEXT,
            cc_address TEXT,
            bcc_address TEXT,
            subject TEXT,
            received_date TEXT,
            content TEXT,
            html_content TEXT,
            file_path TEXT,
            mailbox TEXT,
            has_text_content INTEGER DEFAULT 1,
            has_html_content INTEGER DEFAULT 0,
            has_attachments INTEGER DEFAULT 0,
            is_read INTEGER DEFAULT 0,
            is_flagged INTEGER DEFAULT 0,
            reply_to TEXT,
            in_reply_to TEXT,
            references_ids TEXT,
            mailserver TEXT,
            ai_language_code TEXT,
            ai_language_name TEXT,
            ai_categories TEXT,
            ai_intention TEXT,
            ai_action_required INTEGER DEFAULT 0,
            ai_action_description TEXT,
            ai_summary TEXT,
            ai_analyzed INTEGER DEFAULT 0,
            translated_content TEXT,
            translated_html_content TEXT,
            ai_translated INTEGER DEFAULT 0,
            ai_attempts INTEGER DEFAULT 0,
            ai_next_retry_at INTEGER,
            ai_error_code TEXT,
            ai_error_message TEXT,
            ai_last_error_at INTEGER,
            ai_eligible INTEGER DEFAULT 1,
            UNIQUE(message_id, mailbox)
        `;

        // Create table if not exists (for fresh DBs)
        db.run(`CREATE TABLE IF NOT EXISTS emails (${emailTableSchema})`);

        // Attachments table
        db.run(`CREATE TABLE IF NOT EXISTS attachments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            email_id INTEGER,
            file_name TEXT,
            file_path TEXT,
            mime_type TEXT,
            size INTEGER,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY(email_id) REFERENCES emails(id)
        )`);

        // Drafts table (locally stored email drafts)
        db.run(`CREATE TABLE IF NOT EXISTS drafts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            to_address TEXT,
            cc_address TEXT,
            bcc_address TEXT,
            subject TEXT,
            content TEXT,
            html_content TEXT,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`);

        // AI Analysis table
        db.run(`CREATE TABLE IF NOT EXISTS ai_analysis (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            email_id INTEGER,
            attachment_id INTEGER,
            summary TEXT,
            category TEXT,
            translation TEXT,
            raw_output TEXT,
            original_text TEXT,
            translated_text TEXT,
            source_language TEXT,
            target_language TEXT,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY(email_id) REFERENCES emails(id),
            FOREIGN KEY(attachment_id) REFERENCES attachments(id)
        )`);

        // Attachment OCR table (scanned PDFs/images: tesseract text + sandwich PDF)
        db.run(`CREATE TABLE IF NOT EXISTS attachment_ocr (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            attachment_id INTEGER UNIQUE,
            ocr_text TEXT,
            pages INTEGER,
            lang TEXT,
            engine TEXT,
            sandwich_path TEXT,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY(attachment_id) REFERENCES attachments(id)
        )`, async (err) => {
          if (err) {
            reject(err);
          } else {
            // --- MIGRATION LOGIC ---

            // A. Ensure all columns exist (even for old tables)
            const columnsToAdd = [
              { table: 'emails', col: 'uid INTEGER' },
              { table: 'emails', col: 'ai_language_code TEXT' },
              { table: 'emails', col: 'ai_language_name TEXT' },
              { table: 'emails', col: 'ai_categories TEXT' },
              { table: 'emails', col: 'ai_intention TEXT' },
              { table: 'emails', col: 'ai_action_required INTEGER DEFAULT 0' },
              { table: 'emails', col: 'ai_action_description TEXT' },
              { table: 'emails', col: 'ai_summary TEXT' },
              { table: 'emails', col: 'ai_analyzed INTEGER DEFAULT 0' },
              { table: 'emails', col: 'translated_content TEXT' },
              { table: 'emails', col: 'translated_html_content TEXT' },
              { table: 'emails', col: 'ai_translated INTEGER DEFAULT 0' },
              { table: 'emails', col: 'ai_priority TEXT' },
              { table: 'emails', col: 'ai_attempts INTEGER DEFAULT 0' },
              { table: 'emails', col: 'ai_next_retry_at INTEGER' },
              { table: 'emails', col: 'ai_error_code TEXT' },
              { table: 'emails', col: 'ai_error_message TEXT' },
              { table: 'emails', col: 'ai_last_error_at INTEGER' },
            ];

            for (const mig of columnsToAdd) {
              await new Promise<void>((res) => db.run(`ALTER TABLE ${mig.table} ADD COLUMN ${mig.col}`, () => res()));
            }

            // One-time AI eligibility cutoff: existing unanalyzed emails must
            // NOT be auto-analyzed after this migration — only emails arriving
            // afterwards (ai_eligible defaults to 1 for new rows) are eligible.
            // The schema_meta marker makes this crash-safe and idempotent.
            await new Promise<void>((resolveCutoff) => {
              db.run(`CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT)`, () => {
                db.get(
                  `SELECT value FROM schema_meta WHERE key = 'ai_eligibility_cutoff'`,
                  (metaErr: Error | null, metaRow: any) => {
                    if (!metaErr && metaRow) {
                      resolveCutoff();
                      return;
                    }
                    db.all(`PRAGMA table_info(emails)`, (pragmaErr: Error | null, cols: any[]) => {
                      const hasEligible = Array.isArray(cols) && cols.some((c) => c.name === 'ai_eligible');
                      const runCutoffUpdate = () => {
                        db.run(
                          `UPDATE emails SET ai_eligible = 0 WHERE ai_analyzed = 0 OR ai_analyzed IS NULL`,
                          function (this: { changes: number }, updErr: Error | null) {
                            if (updErr) {
                              console.error('[DB] AI eligibility cutoff failed:', updErr);
                            } else if (this.changes > 0) {
                              console.log(
                                `[DB] AI eligibility cutoff: ${this.changes} existing unanalyzed email(s) excluded from auto-analysis.`
                              );
                            }
                            db.run(
                              `INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('ai_eligibility_cutoff', ?)`,
                              [new Date().toISOString()],
                              () => resolveCutoff()
                            );
                          }
                        );
                      };
                      if (hasEligible) {
                        runCutoffUpdate();
                      } else {
                        db.run(`ALTER TABLE emails ADD COLUMN ai_eligible INTEGER DEFAULT 1`, () => runCutoffUpdate());
                      }
                    });
                  }
                );
              });
            });

            // Index for the async retry scheduler (due unanalyzed INBOX mails).
            await new Promise<void>((res) => {
              db.run(
                `CREATE INDEX IF NOT EXISTS idx_emails_ai_due ON emails(ai_analyzed, ai_next_retry_at)`,
                () => res()
              );
            });

            // B. Detect and fix unique constraint (SQLite migration pattern)
            await new Promise<void>((resolveKeyMig) => {
              db.all("PRAGMA index_list(emails)", async (err, indexes: any[]) => {
                const hasSoloUnique = indexes?.some(idx => idx.unique === 1 && !idx.name.includes('mailbox') && !idx.name.startsWith('sqlite_autoindex'));
                
                if (hasSoloUnique) {
                  console.log("[DB] detected old unique constraint. Recreating emails table for composite key...");
                  db.serialize(() => {
                    db.run("BEGIN TRANSACTION");
                    db.run("ALTER TABLE emails RENAME TO emails_old");
                    db.run(`CREATE TABLE emails (${emailTableSchema})`);
                    db.run("INSERT OR IGNORE INTO emails SELECT * FROM emails_old");
                    db.run("DROP TABLE emails_old");
                    db.run("COMMIT", () => resolveKeyMig());
                  });
                } else {
                  resolveKeyMig();
                }
              });
            });

            // C. Create/Refresh Virtual Tables (Views)
            const views = [
              { name: 'emails_inbox', query: "SELECT * FROM emails WHERE mailbox = 'INBOX'" },
              { name: 'emails_sent', query: "SELECT * FROM emails WHERE mailbox LIKE '%Sent%' OR mailbox LIKE '%Gesendet%'" },
              { name: 'emails_trash', query: "SELECT * FROM emails WHERE mailbox LIKE '%Trash%' OR mailbox LIKE '%Papierkorb%' OR mailbox LIKE '%Deleted%'" },
              { name: 'emails_spam', query: "SELECT * FROM emails WHERE mailbox LIKE '%Spam%' OR mailbox LIKE '%Junk%'" },
              { name: 'emails_drafts', query: "SELECT * FROM emails WHERE mailbox LIKE '%Draft%' OR mailbox LIKE '%Entwürfe%'" },
              { name: 'emails_archive', query: "SELECT * FROM emails WHERE mailbox LIKE '%Archiv%' OR mailbox LIKE '%Archive%'" }
            ];

            for (const view of views) {
              await new Promise<void>((res) => {
                db.run(`DROP VIEW IF EXISTS ${view.name}`, () => {
                  db.run(`CREATE VIEW ${view.name} AS ${view.query}`, () => res());
                });
              });
            }

            // D. Repair bogus German "translations" (mails wrongly flagged as
            // translated into German). Idempotent — affects 0 rows once clean.
            await new Promise<void>((res) => {
              db.run(
                `UPDATE emails SET translated_content = NULL, translated_html_content = NULL, ai_translated = 0
                 WHERE LOWER(COALESCE(ai_language_code, '')) = 'de' AND COALESCE(ai_translated, 0) = 1`,
                function (this: { changes: number }, err: Error | null) {
                  if (!err && this.changes > 0) {
                    console.log(`[DB] Cleared bogus German translations on ${this.changes} email(s).`);
                  }
                  res();
                }
              );
            });

            resolve();
          }
        });
      });
    });
  }
}

const dbManager = new DatabaseManager();
export default dbManager;
