import fs from "fs";
import path from "path";
import dbManager from "../db";
import { ServerConfig } from "../types/config.types";
import { NotFoundError } from "../utils/errors";
import { contactService } from "../services/contact.service";

export interface AttachmentOcrRow {
  attachment_id: number;
  ocr_text: string | null;
  pages: number | null;
  lang: string | null;
  engine: string | null;
  sandwich_path: string | null;
}

export class EmailStorage {
  // Utility function for logging progress
  private logProgress(current: number, total: number, message: string): void {
    const percentage = ((current / total) * 100).toFixed(1);
    // console.log(`[${percentage}%] ${message}`);
  }

  // Get already processed message IDs from the database (optionally scoped to one mailbox)
  async getProcessedMessageIds(serverName: string, mailbox?: string): Promise<string[]> {
    const db = await dbManager.getServerDb(serverName);
    const sql = mailbox
      ? "SELECT message_id FROM emails WHERE UPPER(mailbox) = UPPER(?)"
      : "SELECT message_id FROM emails";
    const params = mailbox ? [mailbox] : [];
    return new Promise((resolve, reject) => {
      db.all(
        sql,
        params,
        (err: Error | null, rows: { message_id: string }[]) => {
          if (err) reject(err);
          // Crucial: Trim and filter out empty IDs to ensure clean comparison state
          else resolve(rows.map((row) => (row.message_id ? row.message_id.trim() : "")).filter(id => id.length > 0));
        }
      );
    });
  }

  // Get email IDs, message IDs, UIDs and mailbox assignments for a specific server
  async getMessageIdsWithMailbox(serverName: string): Promise<{ id: number; message_id: string; mailbox: string; uid: number | null }[]> {
    const db = await dbManager.getServerDb(serverName);
    return new Promise((resolve, reject) => {
      db.all(
        "SELECT id, message_id, mailbox, uid FROM emails",
        (err: Error | null, rows: { id: number; message_id: string; mailbox: string; uid: number | null }[]) => {
          if (err) reject(err);
          else resolve((rows || []).map((r) => ({ ...r, message_id: r.message_id ? r.message_id.trim() : "" })));
        }
      );
    });
  }

  // Delete specific email rows (and their attachments/OCR/AI data) by DB row IDs
  async deleteEmailsByIds(serverName: string, emailIds: number[]): Promise<number> {
    if (emailIds.length === 0) return 0;
    const db = await dbManager.getServerDb(serverName);
    const placeholders = emailIds.map(() => '?').join(',');

    const collectPaths = (): Promise<string[]> =>
      new Promise((resolve) => {
        db.all(
          `SELECT file_path FROM emails WHERE id IN (${placeholders})
           UNION
           SELECT a.file_path FROM attachments a
           WHERE a.email_id IN (${placeholders})
           UNION
           SELECT o.sandwich_path FROM attachment_ocr o
           WHERE o.attachment_id IN (SELECT a2.id FROM attachments a2
             WHERE a2.email_id IN (${placeholders}))`,
          [...emailIds, ...emailIds, ...emailIds],
          (err: Error | null, rows: { file_path?: string; sandwich_path?: string }[]) => {
            if (err) {
              console.error(`[Storage] Failed to collect file paths for deletion by ID:`, err);
              resolve([]);
            } else {
              resolve((rows || []).map((r) => r.file_path || r.sandwich_path).filter((p): p is string => Boolean(p)));
            }
          }
        );
      });

    const filePaths = await collectPaths();

    const changes: number = await new Promise((resolve, reject) => {
      db.serialize(() => {
        db.run(`DELETE FROM ai_analysis WHERE email_id IN (${placeholders})`, emailIds);
        db.run(
          `DELETE FROM attachment_ocr WHERE attachment_id IN (SELECT id FROM attachments WHERE email_id IN (${placeholders}))`,
          emailIds
        );
        db.run(`DELETE FROM attachments WHERE email_id IN (${placeholders})`, emailIds);
        db.run(
          `DELETE FROM emails WHERE id IN (${placeholders})`,
          emailIds,
          function (this: { changes: number }, err: Error | null) {
            if (err) reject(err);
            else resolve(this.changes);
          }
        );
      });
    });

    if (changes > 0 && filePaths.length > 0) {
      const storageEmailsDir = path.join(process.cwd(), "data", serverName, "emails") + path.sep;
      for (const filePath of filePaths) {
        try {
          if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
            console.log(`[Storage] Deleted file: ${filePath}`);
          }
          if (filePath.startsWith(storageEmailsDir) && filePath.endsWith('.json')) {
            const rel = filePath.slice(storageEmailsDir.length).replace(/\.json$/, '.html');
            const htmlPath = path.join(process.cwd(), "data", serverName, "html", rel);
            if (fs.existsSync(htmlPath)) {
              fs.unlinkSync(htmlPath);
            }
          }
        } catch (fsErr) {
          console.error(`[Storage] Failed to delete file ${filePath}:`, fsErr);
        }
      }
    }

    return changes;
  }

  // Delete emails (and their attachments) by message IDs
  async deleteEmailsByMessageIds(serverName: string, messageIds: string[]): Promise<number> {
    if (messageIds.length === 0) return 0;
    const db = await dbManager.getServerDb(serverName);
    const placeholders = messageIds.map(() => '?').join(',');

    // Collect physical file paths BEFORE deleting the rows (sync path must
    // clean up files just like the single-delete path does).
    const collectPaths = (): Promise<string[]> =>
      new Promise((resolve) => {
        db.all(
          `SELECT file_path FROM emails WHERE message_id IN (${placeholders})
           UNION
           SELECT a.file_path FROM attachments a
           WHERE a.email_id IN (SELECT id FROM emails WHERE message_id IN (${placeholders}))
           UNION
           SELECT o.sandwich_path FROM attachment_ocr o
           WHERE o.attachment_id IN (SELECT a2.id FROM attachments a2
             WHERE a2.email_id IN (SELECT id FROM emails WHERE message_id IN (${placeholders})))`,
          [...messageIds, ...messageIds, ...messageIds],
          (err: Error | null, rows: { file_path?: string; sandwich_path?: string }[]) => {
            if (err) {
              console.error(`[Storage] Failed to collect file paths for deletion:`, err);
              resolve([]);
            } else {
              resolve((rows || []).map((r) => r.file_path || r.sandwich_path).filter((p): p is string => Boolean(p)));
            }
          }
        );
      });

    const filePaths = await collectPaths();

    const changes: number = await new Promise((resolve, reject) => {
      db.serialize(() => {
        // Delete AI analysis results
        db.run(
          `DELETE FROM ai_analysis WHERE email_id IN (SELECT id FROM emails WHERE message_id IN (${placeholders}))`,
          messageIds
        );
        // Delete OCR results (sandwich files are removed below)
        db.run(
          `DELETE FROM attachment_ocr WHERE attachment_id IN (SELECT id FROM attachments WHERE email_id IN (SELECT id FROM emails WHERE message_id IN (${placeholders})))`,
          messageIds
        );
        // First delete associated attachments
        db.run(
          `DELETE FROM attachments WHERE email_id IN (SELECT id FROM emails WHERE message_id IN (${placeholders}))`,
          messageIds
        );
        // Then delete the emails themselves
        db.run(
          `DELETE FROM emails WHERE message_id IN (${placeholders})`,
          messageIds,
          function (this: { changes: number }, err: Error | null) {
            if (err) reject(err);
            else resolve(this.changes);
          }
        );
      });
    });

    // Delete physical files (email JSON/HTML + attachments) — best effort,
    // DB state is authoritative even if file deletion fails.
    // Note: the companion .html of a mail JSON lives in html/<mailbox>/,
    // not next to the .json in emails/<mailbox>/.
    if (changes > 0 && filePaths.length > 0) {
      const storageEmailsDir = path.join(process.cwd(), "data", serverName, "emails") + path.sep;
      for (const filePath of filePaths) {
        try {
          if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
            console.log(`[Storage] Deleted file: ${filePath}`);
          }
          if (filePath.startsWith(storageEmailsDir) && filePath.endsWith('.json')) {
            const rel = filePath.slice(storageEmailsDir.length).replace(/\.json$/, '.html');
            const htmlPath = path.join(process.cwd(), "data", serverName, "html", rel);
            if (fs.existsSync(htmlPath)) {
              fs.unlinkSync(htmlPath);
              console.log(`[Storage] Deleted HTML file: ${htmlPath}`);
            }
          }
        } catch (fsErr) {
          console.error(`[Storage] Error deleting file ${filePath}:`, fsErr);
        }
      }
    }

    return changes;
  }

  // Get a specific email by its DB ID
  async getEmailById(serverName: string, emailId: number): Promise<any | null> {
    await this.assertKnownServer(serverName);
    const db = await dbManager.getServerDb(serverName);
    return new Promise((resolve, reject) => {
      db.get(
        "SELECT * FROM emails WHERE id = ?",
        [emailId],
        (err: Error | null, row: any) => {
          if (err) reject(err);
          else resolve(row || null);
        }
      );
    });
  }

  // Delete a single email entirely (DB records across tables + physical files)
  async deleteSingleEmail(serverName: string, emailId: number): Promise<boolean> {
    const db = await dbManager.getServerDb(serverName);
    const self = this;

    // 1. Fetch physical paths for attachments
    const attachmentsResp = await this.getAttachments(emailId, serverName);
    const attachments = attachmentsResp.success ? attachmentsResp.attachments : [];

    // 2. Fetch email record for physical JSON/HTML path
    const email = await this.getEmailById(serverName, emailId);

    return new Promise((resolve, reject) => {
      db.serialize(() => {
        // Delete from ai_analysis table
        db.run(`DELETE FROM ai_analysis WHERE email_id = ?`, [emailId]);

        // Delete from attachments table
        db.run(`DELETE FROM attachments WHERE email_id = ?`, [emailId]);

        // Delete from emails table
        db.run(
          `DELETE FROM emails WHERE id = ?`,
          [emailId],
          function (this: { changes: number }, err: Error | null) {
            if (err) {
              reject(err);
              return;
            }

            // If DB deletion was successful, delete the physical files
            if (this.changes > 0) {
              // OCR results (rows + sandwich PDFs) are cleaned up async (best effort)
              for (const att of attachments) {
                if (att.id) {
                  self.deleteAttachmentOcr(serverName, att.id).catch(() => {});
                }
              }
              try {
                // Delete attachments
                for (const att of attachments) {
                  if (att.file_path && fs.existsSync(att.file_path)) {
                    fs.unlinkSync(att.file_path);
                    console.log(`[Storage] Deleted attachment file: ${att.file_path}`);
                  }
                }

                // Delete JSON and HTML files (companion .html lives in
                // html/<mailbox>/, not next to the .json in emails/<mailbox>/)
                if (email && email.file_path) {
                  if (fs.existsSync(email.file_path)) {
                    fs.unlinkSync(email.file_path);
                    console.log(`[Storage] Deleted email file: ${email.file_path}`);
                  }

                  const storageEmailsDir = path.join(process.cwd(), "data", serverName, "emails") + path.sep;
                  if (email.file_path.startsWith(storageEmailsDir) && email.file_path.endsWith('.json')) {
                    const rel = email.file_path.slice(storageEmailsDir.length).replace(/\.json$/, '.html');
                    const htmlPath = path.join(process.cwd(), "data", serverName, "html", rel);
                    if (fs.existsSync(htmlPath)) {
                      fs.unlinkSync(htmlPath);
                      console.log(`[Storage] Deleted HTML file: ${htmlPath}`);
                    }
                  }
                }
              } catch (fsErr) {
                console.error(`[Storage] Error deleting physical files:`, fsErr);
                // We resolve(true) anyway because the DB record is gone, making the email effectively deleted.
                // The files are just orphaned zombies now.
              }
              resolve(true);
            } else {
              resolve(false); // No rows changed, maybe email didn't exist
            }
          }
        );
      });
    });
  }

  // Update the mailbox assignment for a specific email row by DB ID
  async updateEmailMailboxById(serverName: string, emailId: number, newMailbox: string): Promise<void> {
    const db = await dbManager.getServerDb(serverName);
    try {
      await new Promise<void>((resolve, reject) => {
        db.run(
          "UPDATE emails SET mailbox = ? WHERE id = ?",
          [newMailbox, emailId],
          (err: Error | null) => {
            if (err) reject(err);
            else resolve();
          }
        );
      });
    } catch (err: any) {
      // If a copy with the same (message_id, targetMailbox) already exists, remove the moved source row
      if (err?.code === "SQLITE_CONSTRAINT") {
        await this.deleteEmailsByIds(serverName, [emailId]);
        return;
      }
      throw err;
    }
  }

  // Update the mailbox assignment for a specific email
  async updateEmailMailbox(serverName: string, messageId: string, newMailbox: string): Promise<void> {
    const db = await dbManager.getServerDb(serverName);
    return new Promise((resolve, reject) => {
      db.run(
        "UPDATE emails SET mailbox = ? WHERE message_id = ?",
        [newMailbox, messageId],
        (err: Error | null) => {
          if (err) reject(err);
          else resolve();
        }
      );
    });
  }

  /**
   * Set the read state (\Seen) of a specific email by its DB ID.
   * Returns true if a row was updated.
   */
  async setEmailReadState(serverName: string, emailId: number, isRead: boolean): Promise<boolean> {
    const db = await dbManager.getServerDb(serverName);
    return new Promise((resolve, reject) => {
      db.run(
        "UPDATE emails SET is_read = ? WHERE id = ?",
        [isRead ? 1 : 0, emailId],
        function (this: { changes: number }, err: Error | null) {
          if (err) reject(err);
          else resolve(this.changes > 0);
        }
      );
    });
  }

  /**
   * Set the flagged state (\Flagged / star) of a specific email by its DB ID.
   * Returns true if a row was updated.
   */
  async setEmailFlagState(serverName: string, emailId: number, isFlagged: boolean): Promise<boolean> {
    const db = await dbManager.getServerDb(serverName);
    return new Promise((resolve, reject) => {
      db.run(
        "UPDATE emails SET is_flagged = ? WHERE id = ?",
        [isFlagged ? 1 : 0, emailId],
        function (this: { changes: number }, err: Error | null) {
          if (err) reject(err);
          else resolve(this.changes > 0);
        }
      );
    });
  }

  // Check if email with this messageId exists (for debugging)
  async updateEmailContentByMessageId(
    serverName: string,
    messageId: string,
    content: string,
    htmlContent?: string,
    mailbox?: string,
  ): Promise<void> {
    const db = await dbManager.getServerDb(serverName);
    const sql = mailbox
      ? "UPDATE emails SET content = ?, html_content = COALESCE(?, html_content) WHERE message_id = ? AND UPPER(mailbox) = UPPER(?)"
      : "UPDATE emails SET content = ?, html_content = COALESCE(?, html_content) WHERE message_id = ?";
    const params = mailbox
      ? [content, htmlContent ?? null, messageId, mailbox]
      : [content, htmlContent ?? null, messageId];
    return new Promise((resolve, reject) => {
      db.run(
        sql,
        params,
        (err: Error | null) => (err ? reject(err) : resolve()),
      );
    });
  }

  async emailExistsByMessageId(messageId: string, serverName: string): Promise<boolean> {
    const db = await dbManager.getServerDb(serverName);
    return new Promise((resolve, reject) => {
      db.get(
        "SELECT id FROM emails WHERE message_id = ?",
        [messageId],
        (err: Error | null, row: any) => {
          if (err) reject(err);
          else resolve(!!row);
        }
      );
    });
  }

  /**
   * Normalize plain-text email content while preserving line breaks, paragraphs,
   * and international Unicode characters.
   */
  private sanitizeText(text: string): string {
    if (!text) return text;

    return text
      .replace(/\r\n?/g, "\n")
      // Strip non-printable control chars (keep \t and \n)
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
      // Collapse excessive blank lines (3+ -> 2) without stripping paragraphs
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  // Save email to the database
  async saveEmailToDb(emailData: {
    messageId: string;
    uid: number;
    from: string;
    fromName: string;
    toAddress: string;
    ccAddress: string;
    bccAddress: string;
    subject: string;
    date: string | Date;
    content: string;
    htmlContent: string;
    mailbox: string;
    hasTextContent: boolean;
    hasHtmlContent: boolean;
    hasAttachments: boolean;
    isRead: boolean;
    isFlagged: boolean;
    replyTo: string;
    inReplyTo: string;
    referencesIds: string;
    jsonFilePath: string | null;
    mailserver: string;
  }): Promise<number> {
    const serverName = emailData.mailserver;
    if (!serverName) {
      throw new Error("Mailserver name is required to save email");
    }

    const db = await dbManager.getServerDb(serverName);

    return new Promise((resolve, reject) => {
      // Sanitize content for database storage (remove special characters)
      let sanitizedContent = this.sanitizeText(emailData.content);

      // Check if the sanitized content is empty or just whitespace
      if (!sanitizedContent || sanitizedContent.trim() === "") {
        sanitizedContent = "(No text content available)";
        emailData.hasTextContent = false; // Update hasTextContent flag
      }

      const stmt = db.prepare(`
        INSERT INTO emails (
          message_id, 
          uid,
          from_address,
          from_name,
          to_address,
          cc_address,
          bcc_address,
          subject, 
          received_date, 
          content,
          html_content,
          file_path, 
          mailbox, 
          has_text_content,
          has_html_content,
          has_attachments,
          is_read,
          is_flagged,
          reply_to,
          in_reply_to,
          references_ids,
          mailserver
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      stmt.run(
        emailData.messageId,
        emailData.uid,
        emailData.from,
        emailData.fromName,
        emailData.toAddress,
        emailData.ccAddress,
        emailData.bccAddress,
        emailData.subject,
        emailData.date,
        sanitizedContent,
        emailData.htmlContent,
        emailData.jsonFilePath,
        emailData.mailbox,
        emailData.hasTextContent ? 1 : 0,
        emailData.hasHtmlContent ? 1 : 0,
        emailData.hasAttachments ? 1 : 0,
        emailData.isRead ? 1 : 0,
        emailData.isFlagged ? 1 : 0,
        emailData.replyTo,
        emailData.inReplyTo,
        emailData.referencesIds,
        emailData.mailserver,
        function (this: { lastID: number }, err: Error | null) {
          if (err) {
            reject(err);
          } else {
            const insertedId = this.lastID;
            // Fire-and-forget contact capture (must not slow down or block IMAP sync)
            contactService
              .captureFromEmail({
                from: emailData.from,
                fromName: emailData.fromName,
                to: emailData.toAddress,
                cc: emailData.ccAddress,
                mailbox: emailData.mailbox,
                source: "received",
              })
              .catch(() => {});
            resolve(insertedId);
          }
        }
      );
    });
  }

  // Save attachment to the database
  async saveAttachmentToDb(
    serverName: string,
    emailId: number,
    fileName: string,
    filePath: string,
    mimeType: string | null = null
  ): Promise<number> {
    const db = await dbManager.getServerDb(serverName);
    return new Promise((resolve, reject) => {
      const stmt = db.prepare(`
        INSERT INTO attachments (
          email_id, 
          file_name, 
          file_path, 
          mime_type,
          size
        )
        VALUES (?, ?, ?, ?, ?)
      `);

      const fileSize = fs.statSync(filePath).size;

      stmt.run(
        emailId,
        fileName,
        filePath,
        mimeType,
        fileSize,
        function (this: { lastID: number }, err: Error | null) {
          if (err) reject(err);
          else resolve(this.lastID);
        }
      );
    });
  }

  // Test database connection (MASTER)
  async testConnection(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      dbManager.getMasterDb().get("SELECT 1", (err: Error | null) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }

  // Get valid total count (For a specific server)
  async getEmailCount(serverName: string): Promise<number> {
    const db = await dbManager.getServerDb(serverName);
    return new Promise<number>((resolve, reject) => {
      db.get("SELECT COUNT(*) as count FROM emails", (err, row: any) => {
        if (err) reject(err);
        else resolve(row?.count || 0);
      });
    });
  }

  async getUnreadInboxCount(serverName: string): Promise<number> {
    const db = await dbManager.getServerDb(serverName);
    return new Promise<number>((resolve, reject) => {
      db.get(
        "SELECT COUNT(*) as count FROM emails WHERE UPPER(mailbox) = 'INBOX' AND ai_analyzed = 1 AND (is_read = 0 OR is_read IS NULL)",
        (err, row: any) => {
          if (err) reject(err);
          else resolve(row?.count || 0);
        }
      );
    });
  }

  // Get emails from the database filtered by mailbox (case-insensitive,
  // consistent with getUnanalyzedEmails which matches UPPER(mailbox) = 'INBOX').
  // Gating rule: INBOX mails are only listed once fully analyzed
  // (ai_analyzed = 1) — new mails appear after the AI analysis completes and
  // the queue emits the 'new-emails' socket event.
  // Other folders are never AI-processed and always listed.
  async getEmailsByMailbox(mailbox: string, mailserver: string, page: number = 1, limit: number = 50): Promise<{ success: boolean; count: number; total: number; emails: any[] }> {
    await this.assertKnownServer(mailserver);
    const inboxOnly = mailbox.toUpperCase() === "INBOX";
    const analyzedClause = inboxOnly ? " AND e.ai_analyzed = 1" : "";
    const analyzedCountClause = inboxOnly ? " AND ai_analyzed = 1" : "";
    const db = await dbManager.getServerDb(mailserver);
    return new Promise((resolve, reject) => {
      db.get(`SELECT COUNT(*) as total FROM emails WHERE UPPER(mailbox) = UPPER(?)${analyzedCountClause}`, [mailbox], (err, countRow: any) => {
        if (err) return reject(err);
        const total = countRow.total || 0;

        let query = `
          SELECT e.*,
            (SELECT COUNT(*) FROM attachments a WHERE a.email_id = e.id) as attachment_count
          FROM emails e
          WHERE UPPER(e.mailbox) = UPPER(?)${analyzedClause}
        `;

        query += " ORDER BY e.received_date DESC LIMIT ? OFFSET ?";

        const offset = (page - 1) * limit;
        const params: any[] = [mailbox, limit, offset];

        db.all(query, params, (err: Error | null, rows: any[]) => {
          if (err) {
            reject(err);
          } else {
            resolve({
              success: true,
              count: rows.length,
              total: total,
              emails: rows,
            });
          }
        });
      });
    });
  }

  /**
   * Full-text search over subject, sender, recipients and content of a server's emails.
   * Uses LIKE matching (case-insensitive for ASCII); optionally restricted to one mailbox.
   */
  async searchEmails(
    serverName: string,
    searchQuery: string,
    mailbox: string | null,
    page: number = 1,
    limit: number = 50
  ): Promise<{ success: boolean; count: number; total: number; query: string; emails: any[] }> {
    await this.assertKnownServer(serverName);
    const db = await dbManager.getServerDb(serverName);

    const likePattern = `%${searchQuery}%`;
    const searchableFields = ["subject", "from_address", "from_name", "to_address", "cc_address", "content"];
    const whereClauses = searchableFields.map((f) => `e.${f} LIKE ?`).join(" OR ");
    const baseParams: any[] = searchableFields.map(() => likePattern);

    // Restrict to a specific mailbox (including its sub-mailboxes) when provided
    let mailboxClause = "";
    if (mailbox) {
      mailboxClause = " AND (UPPER(e.mailbox) = UPPER(?) OR UPPER(e.mailbox) LIKE UPPER(?))";
      baseParams.push(mailbox, `${mailbox}/%`);
    }
    // Gating rule: INBOX mails only once fully analyzed (see getEmailsByMailbox)
    const gatingClause = " AND (UPPER(e.mailbox) != 'INBOX' OR e.ai_analyzed = 1)";

    return new Promise((resolve, reject) => {
      db.get(
        `SELECT COUNT(*) as total FROM emails e WHERE (${whereClauses})${mailboxClause}${gatingClause}`,
        [...baseParams],
        (countErr: Error | null, countRow: any) => {
          if (countErr) return reject(countErr);
          const total = countRow.total || 0;

          const offset = (page - 1) * limit;
          const query = `
            SELECT e.*,
              (SELECT COUNT(*) FROM attachments a WHERE a.email_id = e.id) as attachment_count
            FROM emails e
            WHERE (${whereClauses})${mailboxClause}${gatingClause}
            ORDER BY e.received_date DESC
            LIMIT ? OFFSET ?
          `;
          const params = [...baseParams, limit, offset];

          db.all(query, params, (err: Error | null, rows: any[]) => {
            if (err) {
              reject(err);
            } else {
              resolve({
                success: true,
                count: rows.length,
                total,
                query: searchQuery,
                emails: rows,
              });
            }
          });
        }
      );
    });
  }

  // Get attachments for a specific email
  async getAttachments(emailId: number, mailserver: string): Promise<{ success: boolean; attachments: any[] }> {
    await this.assertKnownServer(mailserver);
    const db = await dbManager.getServerDb(mailserver);
    return new Promise((resolve, reject) => {
      db.all(
        "SELECT id, email_id, file_name, file_path, mime_type, size FROM attachments WHERE email_id = ?",
        [emailId],
        (err: Error | null, rows: any[]) => {
          if (err) {
            reject(err);
          } else {
            resolve({
              success: true,
              attachments: rows,
            });
          }
        }
      );
    });
  }

  // Get single attachment by ID
  async getAttachment(attachmentId: number, mailserver: string): Promise<any | null> {
    await this.assertKnownServer(mailserver);
    const db = await dbManager.getServerDb(mailserver);
    return new Promise((resolve, reject) => {
      db.get(
        "SELECT id, email_id, file_name, file_path, mime_type, size FROM attachments WHERE id = ?",
        [attachmentId],
        (err: Error | null, row: any) => {
          if (err) {
            reject(err);
          } else {
            resolve(row || null);
          }
        }
      );
    });
  }

  // Get cached LLM summary for an attachment (from ai_analysis table)
  async getAttachmentAnalysis(serverName: string, attachmentId: number): Promise<string | null> {
    const db = await dbManager.getServerDb(serverName);
    return new Promise((resolve, reject) => {
      db.get(
        "SELECT summary FROM ai_analysis WHERE attachment_id = ? AND summary IS NOT NULL ORDER BY id DESC LIMIT 1",
        [attachmentId],
        (err: Error | null, row: any) => {
          if (err) reject(err);
          else resolve(row?.summary ?? null);
        }
      );
    });
  }

  // Store an attachment summary in the ai_analysis table
  async saveAttachmentAnalysis(serverName: string, emailId: number | null, attachmentId: number, summary: string): Promise<void> {
    const db = await dbManager.getServerDb(serverName);
    await new Promise<void>((resolve, reject) => {
      db.run(
        "INSERT INTO ai_analysis (email_id, attachment_id, summary) VALUES (?, ?, ?)",
        [emailId, attachmentId, summary],
        (err: Error | null) => (err ? reject(err) : resolve())
      );
    });
  }
  // Get stored OCR result for an attachment (from attachment_ocr table)
  async getAttachmentOcr(serverName: string, attachmentId: number): Promise<AttachmentOcrRow | null> {
    const db = await dbManager.getServerDb(serverName);
    return new Promise((resolve, reject) => {
      db.get(
        "SELECT attachment_id, ocr_text, pages, lang, engine, sandwich_path FROM attachment_ocr WHERE attachment_id = ?",
        [attachmentId],
        (err: Error | null, row: any) => {
          if (err) reject(err);
          else resolve(row || null);
        }
      );
    });
  }

  // Store (or replace) the OCR result for an attachment
  async saveAttachmentOcr(
    serverName: string,
    attachmentId: number,
    data: { ocr_text: string; pages?: number | null; lang?: string | null; engine?: string | null; sandwich_path?: string | null }
  ): Promise<void> {
    const db = await dbManager.getServerDb(serverName);
    await new Promise<void>((resolve, reject) => {
      db.run(
        `INSERT INTO attachment_ocr (attachment_id, ocr_text, pages, lang, engine, sandwich_path)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(attachment_id) DO UPDATE SET
           ocr_text = excluded.ocr_text, pages = excluded.pages, lang = excluded.lang,
           engine = excluded.engine, sandwich_path = excluded.sandwich_path`,
        [attachmentId, data.ocr_text, data.pages ?? null, data.lang ?? null, data.engine ?? null, data.sandwich_path ?? null],
        (err: Error | null) => (err ? reject(err) : resolve())
      );
    });
  }

  // Delete the OCR result (row + sandwich file) for an attachment
  async deleteAttachmentOcr(serverName: string, attachmentId: number): Promise<void> {
    const existing = await this.getAttachmentOcr(serverName, attachmentId).catch(() => null);
    const db = await dbManager.getServerDb(serverName);
    await new Promise<void>((resolve) => {
      db.run("DELETE FROM attachment_ocr WHERE attachment_id = ?", [attachmentId], () => resolve());
    });
    if (existing?.sandwich_path) {
      try {
        if (fs.existsSync(existing.sandwich_path)) {
          fs.unlinkSync(existing.sandwich_path);
          console.log(`[Storage] Deleted OCR sandwich file: ${existing.sandwich_path}`);
        }
      } catch (err) {
        console.error(`[Storage] Error deleting OCR sandwich file:`, err);
      }
    }
  }

  // Get list of available mailboxes (merges config with database content)
  async getAvailableMailboxes(mailserver: string): Promise<{ success: boolean; count: number; mailboxes: string[] }> {
    await this.assertKnownServer(mailserver);
    const db = await dbManager.getServerDb(mailserver);
    
    // 1. Get configured mailboxes from Master DB
    const config = await this.getServerConfigByName(mailserver);
    const configuredMailboxes = config?.mailboxes || [];

    return new Promise((resolve, reject) => {
      // 2. Get mailboxes that actually have emails in the DB
      let query = `
        SELECT DISTINCT mailbox 
        FROM emails 
        WHERE mailbox IS NOT NULL 
      `;

      db.all(query, [], (err: Error | null, rows: { mailbox: string }[]) => {
        if (err) {
          reject(err);
        } else {
          const dbMailboxes = rows.map((row) => row.mailbox);
          
          // 3. Merge both lists (Set handles uniqueness)
          const allMailboxes = new Set([...configuredMailboxes, ...dbMailboxes]);
          
          // Convert back to array and sort
          const result = Array.from(allMailboxes).sort();

          resolve({
            success: true,
            count: result.length,
            mailboxes: result,
          });
        }
      });
    });
  }


  // Save AI analysis result to database
  async saveAnalysisToDb(serverName: string, analysisData: {
    emailId: number;
    attachmentId?: number | null;
    summary?: string | null;
    category?: string | null;
    translation: string;
    rawOutput?: string | null;
    originalText?: string | null;
    translatedText?: string | null;
    sourceLanguage?: string | null;
    targetLanguage?: string | null;
  }): Promise<number> {
    const db = await dbManager.getServerDb(serverName);
    return new Promise((resolve, reject) => {
      const stmt = db.prepare(`
        INSERT INTO ai_analysis (
          email_id,
          attachment_id,
          summary,
          category,
          translation,
          raw_output,
          original_text,
          translated_text,
          source_language,
          target_language
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      stmt.run(
        analysisData.emailId,
        analysisData.attachmentId || null,
        analysisData.summary || null,
        analysisData.category || null,
        analysisData.translation,
        analysisData.rawOutput || null,
        analysisData.originalText || null,
        analysisData.translatedText || null,
        analysisData.sourceLanguage || null,
        analysisData.targetLanguage || null,
        function (this: { lastID: number }, err: Error | null) {
          if (err) reject(err);
          else resolve(this.lastID);
        }
      );
    });
  }

  // Update AI Analysis data directly in the emails table.
  // NOTE: ai_analyzed is intentionally NOT set here — it is only set by
  // markEmailAnalyzed() once ALL pipeline steps (analysis + translation)
  // succeeded. This keeps partially failed mails retryable.
  async updateEmailAiAnalysis(
    serverName: string,
    emailId: number,
    analysisData: {
      ai_language_code?: string;
      ai_language_name?: string;
      ai_categories?: string[];
      ai_intention?: string;
      ai_action_required?: boolean;
      ai_action_description?: string;
      ai_summary?: string;
      ai_priority?: string;
    }
  ): Promise<void> {
    const db = await dbManager.getServerDb(serverName);
    return new Promise((resolve, reject) => {
      const categoriesJson = analysisData.ai_categories ? JSON.stringify(analysisData.ai_categories) : null;

      const stmt = db.prepare(`
        UPDATE emails 
        SET 
          ai_language_code = ?,
          ai_language_name = ?,
          ai_categories = ?,
          ai_intention = ?,
          ai_action_required = ?,
          ai_action_description = ?,
          ai_summary = ?,
          ai_priority = ?
        WHERE id = ?
      `);

      stmt.run(
        analysisData.ai_language_code || null,
        analysisData.ai_language_name || null,
        categoriesJson,
        analysisData.ai_intention || null,
        analysisData.ai_action_required ? 1 : 0,
        analysisData.ai_action_description || null,
        analysisData.ai_summary || null,
        analysisData.ai_priority || null,
        emailId,
        (err: Error | null) => {
          if (err) reject(err);
          else resolve();
        }
      );
    });
  }

  /**
   * Marks an email as fully analyzed (analysis + translation complete) and
   * clears all retry/error state. Only called at the very end of the pipeline.
   */
  async markEmailAnalyzed(serverName: string, emailId: number): Promise<void> {
    const db = await dbManager.getServerDb(serverName);
    await new Promise<void>((resolve, reject) => {
      db.run(
        `UPDATE emails
         SET ai_analyzed = 1,
             ai_attempts = 0,
             ai_next_retry_at = NULL,
             ai_error_code = NULL,
             ai_error_message = NULL
         WHERE id = ?`,
        [emailId],
        (err: Error | null) => (err ? reject(err) : resolve())
      );
    });
  }

  /**
   * Persists a failed analysis attempt (error class + message + next retry
   * time) so retries survive restarts. The mail stays ai_analyzed = 0.
   */
  async markEmailAnalysisFailure(
    serverName: string,
    emailId: number,
    data: { attempts: number; code: string; message: string; nextRetryAt: number }
  ): Promise<void> {
    const db = await dbManager.getServerDb(serverName);
    await new Promise<void>((resolve, reject) => {
      db.run(
        `UPDATE emails
         SET ai_attempts = ?,
             ai_error_code = ?,
             ai_error_message = ?,
             ai_last_error_at = ?,
             ai_next_retry_at = ?
         WHERE id = ?`,
        [data.attempts, data.code, data.message, Date.now(), data.nextRetryAt, emailId],
        (err: Error | null) => (err ? reject(err) : resolve())
      );
    });
  }

  /**
   * Marks an email as analyzed after the retry budget is exhausted. The error
   * details are kept for diagnostics, no further retries are scheduled.
   */
  async markEmailAnalysisGaveUp(
    serverName: string,
    emailId: number,
    data: { attempts: number; code: string; message: string }
  ): Promise<void> {
    const db = await dbManager.getServerDb(serverName);
    await new Promise<void>((resolve, reject) => {
      db.run(
        `UPDATE emails
         SET ai_analyzed = 1,
             ai_attempts = ?,
             ai_error_code = ?,
             ai_error_message = ?,
             ai_last_error_at = ?,
             ai_next_retry_at = NULL
         WHERE id = ?`,
        [data.attempts, data.code, data.message, Date.now(), emailId],
        (err: Error | null) => (err ? reject(err) : resolve())
      );
    });
  }

  // Get unanalyzed emails (INBOX only). Only auto-eligible mails are counted
  // so legacy rows excluded by the migration cutoff do not keep the status
  // "pending" forever.
  async getUnanalyzedEmails(serverName: string): Promise<{ id: number, message_id: string, content: string }[]> {
    const db = await dbManager.getServerDb(serverName);
    return new Promise((resolve, reject) => {
      db.all(
        "SELECT id, message_id, content FROM emails WHERE (ai_analyzed = 0 OR ai_analyzed IS NULL) AND UPPER(mailbox) = 'INBOX' AND COALESCE(ai_eligible, 1) = 1",
        (err: Error | null, rows: any[]) => {
          if (err) reject(err);
          else resolve(rows || []);
        }
      );
    });
  }

  /**
   * Unanalyzed, auto-eligible INBOX emails whose retry time has come
   * (ai_next_retry_at is NULL or <= now). Used by the async analysis queue /
   * retry scheduler so a failed mail is not retried before its backoff has
   * elapsed and legacy mails (ai_eligible = 0) are never picked up.
   */
  async getDueUnanalyzedEmails(
    serverName: string,
    now: number = Date.now()
  ): Promise<{ id: number; message_id: string; content: string; ai_attempts: number | null }[]> {
    const db = await dbManager.getServerDb(serverName);
    return new Promise((resolve, reject) => {
      db.all(
        `SELECT id, message_id, content, ai_attempts FROM emails
         WHERE (ai_analyzed = 0 OR ai_analyzed IS NULL)
           AND UPPER(mailbox) = 'INBOX'
           AND COALESCE(ai_eligible, 1) = 1
           AND (ai_next_retry_at IS NULL OR ai_next_retry_at <= ?)`,
        [now],
        (err: Error | null, rows: any[]) => {
          if (err) reject(err);
          else resolve(rows || []);
        }
      );
    });
  }

  // Save the detected source language without touching analysis fields
  async updateEmailLanguage(
    serverName: string,
    emailId: number,
    code: string,
    name?: string
  ): Promise<void> {
    const db = await dbManager.getServerDb(serverName);
    return new Promise((resolve, reject) => {
      const stmt = db.prepare(`
        UPDATE emails
        SET
          ai_language_code = ?,
          ai_language_name = COALESCE(?, ai_language_name)
        WHERE id = ?
      `);

      stmt.run(code, name || null, emailId, (err: Error | null) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }

  // Save translation data for an email
  async updateEmailTranslation(
    serverName: string,
    emailId: number,
    data: {
      translated_content?: string;
      translated_html_content?: string;
    }
  ): Promise<void> {
    const db = await dbManager.getServerDb(serverName);
    return new Promise((resolve, reject) => {
      const stmt = db.prepare(`
        UPDATE emails 
        SET 
          translated_content = ?,
          translated_html_content = ?,
          ai_translated = 1
        WHERE id = ?
      `);

      stmt.run(
        data.translated_content || null,
        data.translated_html_content || null,
        emailId,
        (err: Error | null) => {
          if (err) reject(err);
          else resolve();
        }
      );
    });
  }

  // Get analyzed non-German emails that haven't been translated yet
  async getUntranslatedEmails(serverName: string): Promise<{ id: number, content: string, html_content: string }[]> {
    const db = await dbManager.getServerDb(serverName);
    return new Promise((resolve, reject) => {
      db.all(
        `SELECT id, content, html_content FROM emails 
         WHERE ai_analyzed = 1 
         AND ai_language_code IS NOT NULL 
         AND ai_language_code != 'de' 
         AND (ai_translated = 0 OR ai_translated IS NULL)`,
        (err: Error | null, rows: any[]) => {
          if (err) reject(err);
          else resolve(rows || []);
        }
      );
    });
  }


  // Guard for user-supplied server names from API routes: rejects unknown
  // names instead of silently auto-creating an empty server_<name>.db
  // (which would show an empty inbox without any error).
  async assertKnownServer(serverName: string): Promise<ServerConfig> {
    const config = await this.getServerConfigByName(serverName);
    if (!config) {
      throw new NotFoundError(`Email server '${serverName}'`);
    }
    return config;
  }

  // Get server config by name (MASTER DB)
  async getServerConfigByName(name: string): Promise<ServerConfig | null> {
    const db = dbManager.getMasterDb();
    return new Promise((resolve, reject) => {
      db.get(
        "SELECT id, name, host, port, user, password, secure, smtp_host, smtp_port, smtp_user, smtp_password, smtp_secure, mailboxes FROM email_servers WHERE name = ?",
        [name],
        (err: Error | null, row: any) => {
          if (err) {
            reject(err);
          } else if (row) {
            let parsedMailboxes: string[] | undefined;
            if (row.mailboxes) {
              try { parsedMailboxes = JSON.parse(row.mailboxes); } catch { parsedMailboxes = undefined; }
            }
            resolve({
              id: row.id,
              name: row.name,
              host: row.host,
              port: row.port,
              user: row.user,
              password: row.password,
              secure: !!row.secure,
              smtp_host: row.smtp_host,
              smtp_port: row.smtp_port,
              smtp_user: row.smtp_user,
              smtp_password: row.smtp_password,
              smtp_secure: !!row.smtp_secure,
              mailboxes: parsedMailboxes,
            });
          } else {
            resolve(null);
          }
        }
      );
    });
  }

  // Save or update server config (MASTER DB)
  async saveServerConfig(config: {
    id?: number;
    name: string;
    host: string;
    port: number;
    user: string;
    password: string;
    secure: boolean;
    is_default?: boolean;
    smtp_host?: string;
    smtp_port?: number;
    smtp_user?: string;
    smtp_password?: string;
    smtp_secure?: boolean;
    mailboxes?: string[];
  }): Promise<number> {
    const db = dbManager.getMasterDb();
    return new Promise((resolve, reject) => {
      // If is_default is true, first unset all other defaults
      const unsetDefaults = config.is_default
        ? new Promise<void>((res, rej) => {
          db.run("UPDATE email_servers SET is_default = 0", (err: Error | null) => {
            if (err) rej(err);
            else res();
          });
        })
        : Promise.resolve();

      unsetDefaults
        .then(() => {
          const mailboxesJson = config.mailboxes ? JSON.stringify(config.mailboxes) : null;

          if (config.id) {
            // Update existing server by ID
            db.run(
              `UPDATE email_servers SET
                name = ?,
                host = ?,
                port = ?,
                user = ?,
                password = ?,
                secure = ?,
                is_default = ?,
                smtp_host = ?,
                smtp_port = ?,
                smtp_user = ?,
                smtp_password = ?,
                smtp_secure = ?,
                mailboxes = ?
               WHERE id = ?`,
              [
                config.name,
                config.host,
                config.port,
                config.user,
                config.password,
                config.secure ? 1 : 0,
                config.is_default ? 1 : 0,
                config.smtp_host,
                config.smtp_port,
                config.smtp_user,
                config.smtp_password,
                config.smtp_secure ? 1 : 0,
                mailboxesJson,
                config.id,
              ],
              function (this: { changes: number }, err: Error | null) {
                if (err) {
                  console.error("[EmailStorage] Update Error:", err);
                  reject(err);
                } else if (this.changes === 0) {
                  console.warn(`[EmailStorage] Server with ID ${config.id} not found during update`);
                  reject(new Error(`Server with ID ${config.id} not found`));
                } else {
                  console.log(`[EmailStorage] Updated server ID ${config.id}`);
                  resolve(config.id!);
                }
              }
            );
          } else {
            // Insert new server
            db.run(
              `INSERT INTO email_servers (name, host, port, user, password, secure, is_default, smtp_host, smtp_port, smtp_user, smtp_password, smtp_secure, mailboxes)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                config.name,
                config.host,
                config.port,
                config.user,
                config.password,
                config.secure ? 1 : 0,
                config.is_default ? 1 : 0,
                config.smtp_host,
                config.smtp_port,
                config.smtp_user,
                config.smtp_password,
                config.smtp_secure ? 1 : 0,
                mailboxesJson,
              ],
              function (this: { lastID: number }, err: Error | null) {
                if (err) {
                  console.error("[EmailStorage] Insert Error:", err);
                  reject(err);
                  return;
                }

                console.log(`[EmailStorage] Created new server ID ${this.lastID}`);

                const newId = this.lastID;

                // Initialize the server specific database immediately
                dbManager.getServerDb(config.name)
                  .then(() => console.log(`Initialized database for server: ${config.name}`))
                  .catch(err => console.error(`Failed to initialize database for server: ${config.name}`, err));


                // Auto-set as default if only one server exists
                db.get(
                  "SELECT COUNT(*) as count FROM email_servers",
                  [],
                  (countErr: Error | null, row: any) => {
                    if (countErr) {
                      reject(countErr);
                      return;
                    }

                    if (row.count === 1) {
                      db.run(
                        "UPDATE email_servers SET is_default = 1 WHERE id = ?",
                        [newId],
                        (updateErr: Error | null) => {
                          if (updateErr) reject(updateErr);
                          else resolve(newId);
                        }
                      );
                    } else {
                      resolve(newId);
                    }
                  }
                );
              }
            );
          }
        })
        .catch(reject);
    });
  }


  // Get all server configs (MASTER DB)
  async getAllServerConfigs(): Promise<ServerConfig[]> {
    const db = dbManager.getMasterDb();
    return new Promise((resolve, reject) => {
      db.all(
        "SELECT id, name, host, port, user, password, secure, is_default, smtp_host, smtp_port, smtp_user, smtp_password, smtp_secure, mailboxes FROM email_servers ORDER BY name",
        [],
        (err: Error | null, rows: any[]) => {
          if (err) {
            reject(err);
          } else {
            // Convert SQLite integers to booleans and parse JSON for cleaner API
            const servers = rows.map(row => {
              let parsedMailboxes: string[] | undefined;
              if (row.mailboxes) {
                try { parsedMailboxes = JSON.parse(row.mailboxes); } catch { parsedMailboxes = undefined; }
              }
              return {
                ...row,
                secure: !!row.secure,
                is_default: !!row.is_default,
                smtp_secure: !!row.smtp_secure,
                mailboxes: parsedMailboxes || null,
              };
            });
            resolve(servers);
          }
        }
      );
    });
  }

  // Delete server config by name (MASTER DB + Delete File)
  async deleteServerConfig(name: string): Promise<boolean> {
    const db = dbManager.getMasterDb();
    return new Promise((resolve, reject) => {
      db.run(
        "DELETE FROM email_servers WHERE name = ?",
        [name],
        async function (this: { changes: number }, err: Error | null) {
          if (err) {
            reject(err);
          } else {
            if (this.changes > 0) {
              // Also delete the server specific database file
              try {
                await dbManager.deleteServerDb(name);
                console.log(`Deleted database for server: ${name}`);
              } catch (delErr) {
                console.error(`Failed to delete database for server: ${name}`, delErr);
              }
            }
            resolve(this.changes > 0);
          }
        }
      );
    });
  }
}
