import fs from "fs";
import path from "path";
import dbManager from "../db";
import { emailSenderController } from "../container";
import { socketService } from "./socket.service";

// ─────────────────────────────────────────────────────────────────────────────
// Outbox queue — asynchronous email dispatch with retries.
//
// Flow: POST /api/email/send → enqueue() stores the mail in the `outbox` table
// (master DB) and moves uploaded attachments to data/outbox/<id>/.
// A background worker polls every 10s, sends pending jobs via the SMTP sender
// and retries failed jobs up to MAX_ATTEMPTS times. Status changes are pushed
// to clients through the `outbox-updated` socket event.
// ─────────────────────────────────────────────────────────────────────────────

const MAX_ATTEMPTS = 3;
const RETRY_BASE_DELAY_MS = 60_000; // 1 min, doubled per attempt
const POLL_INTERVAL_MS = 10_000;

export interface OutboxEnqueueInput {
  serverName?: string;
  from?: string;
  to: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  content?: string;
  htmlContent?: string;
  originalContent?: string;
  translationLanguage?: string;
  sentContent?: string;
}

interface AttachmentRef {
  filename: string;
  path: string;
  contentType: string;
}

export interface OutboxJobRow {
  id: number;
  server_name: string;
  from_address: string | null;
  to_address: string;
  cc_address: string | null;
  bcc_address: string | null;
  subject: string | null;
  content: string | null;
  html_content: string | null;
  original_content: string | null;
  translation_language: string | null;
  sent_content: string | null;
  attachment_paths: string | null;
  status: "pending" | "sending" | "sent" | "failed";
  attempts: number;
  next_attempt_at: number | null;
  sent_at: string | null;
  last_error: string | null;
  message_id: string | null;
}

interface OutboxCountRow {
  pendingCount?: number | null;
  sentCount?: number | null;
  failedCount?: number | null;
}

class OutboxService {
  private isProcessing = false;
  private timer: ReturnType<typeof setInterval> | null = null;

  private getDb() {
    return dbManager.getMasterDb();
  }

  private getAttachmentDir(outboxId: number): string {
    const dir = path.join(process.cwd(), "data", "outbox", String(outboxId));
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
  }

  // ── Public API: enqueue / list / cancel ──────────────────────────────────

  /** Adds a mail to the send queue. Returns the new outbox job ID. */
  async enqueue(input: OutboxEnqueueInput, attachmentRefs: AttachmentRef[] = []): Promise<number> {
    const db = this.getDb();

    const outboxId = await new Promise<number>((resolve, reject) => {
      db.run(
        `INSERT INTO outbox (server_name, from_address, to_address, cc_address, bcc_address, subject, content, html_content, original_content, translation_language, sent_content)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          input.serverName ?? null,
          input.from ?? null,
          input.to,
          input.cc ?? null,
          input.bcc ?? null,
          input.subject ?? null,
          input.content ?? null,
          input.htmlContent ?? null,
          input.originalContent ?? null,
          input.translationLanguage ?? null,
          input.sentContent ?? null,
        ],
        function (this: { lastID: number }, err: Error | null) {
          if (err) reject(err);
          else resolve(this.lastID);
        }
      );
    });

    // Move uploaded attachments from the multer temp dir into a stable location.
    // NOTE: copy+unlink instead of rename — uploads/ (container overlay fs)
    // and data/outbox/ (PVC mount) may live on different filesystems, where
    // rename fails with EXDEV (cross-device link not permitted).
    if (attachmentRefs.length > 0) {
      const dir = this.getAttachmentDir(outboxId);
      const stored: AttachmentRef[] = [];
      try {
        for (const ref of attachmentRefs) {
          if (ref.path && fs.existsSync(ref.path)) {
            const target = path.join(dir, `${Date.now()}_${ref.filename}`);
            fs.copyFileSync(ref.path, target);
            fs.unlinkSync(ref.path);
            stored.push({ ...ref, path: target });
          }
        }
      } catch (moveErr) {
        // Rollback: remove the already-inserted outbox row + copied files,
        // so no orphaned pending job with invalid paths remains.
        for (const s of stored) {
          try {
            if (s.path && fs.existsSync(s.path)) fs.unlinkSync(s.path);
          } catch { /* ignore */ }
        }
        await new Promise<void>((resolve) => {
          db.run("DELETE FROM outbox WHERE id = ?", [outboxId], () => resolve());
        });
        throw moveErr;
      }
      await new Promise<void>((resolve, reject) => {
        db.run(
          "UPDATE outbox SET attachment_paths = ? WHERE id = ?",
          [JSON.stringify(stored), outboxId],
          (err: Error | null) => (err ? reject(err) : resolve())
        );
      });
    }

    console.log(`[Outbox] Queued mail #${outboxId} to ${input.to}`);
    this.emitUpdate();
    return outboxId;
  }

  /** Lists queued/sent/failed mails, newest first. */
  async list(status?: string): Promise<OutboxJobRow[]> {
    const db = this.getDb();
    return new Promise((resolve, reject) => {
      const query = status
        ? "SELECT * FROM outbox WHERE status = ? ORDER BY id DESC LIMIT 200"
        : "SELECT * FROM outbox ORDER BY id DESC LIMIT 200";
      const params = status ? [status] : [];
      db.all(query, params, (err: Error | null, rows: OutboxJobRow[]) => {
        if (err) reject(err);
        else resolve(rows || []);
      });
    });
  }

  /** Removes a job that has not been sent yet (pending/failed). */
  async cancel(id: number): Promise<boolean> {
    const db = this.getDb();
    const row = await new Promise<OutboxJobRow | null>((resolve, reject) => {
      db.get("SELECT * FROM outbox WHERE id = ?", [id], (err: Error | null, row: OutboxJobRow | undefined) =>
        err ? reject(err) : resolve(row || null)
      );
    });

    if (!row || row.status === "sent" || row.status === "sending") {
      return false;
    }

    await new Promise<void>((resolve, reject) => {
      db.run("DELETE FROM outbox WHERE id = ?", [id], (err: Error | null) =>
        err ? reject(err) : resolve()
      );
    });
    this.deleteAttachmentFiles(row);
    this.emitUpdate();
    return true;
  }

  // ── Background worker ─────────────────────────────────────────────────────

  /** Starts the background worker and recovers jobs stuck in 'sending'. */
  start() {
    if (this.timer) return;
    console.log(`[Outbox] Worker started — poll interval ${POLL_INTERVAL_MS / 1000}s, max ${MAX_ATTEMPTS} attempts.`);

    // Recover jobs interrupted by a restart
    this.getDb().run(
      "UPDATE outbox SET status = 'pending' WHERE status = 'sending'",
      () => {}
    );

    this.timer = setInterval(() => this.processQueue(), POLL_INTERVAL_MS);
    this.processQueue();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async processQueue(): Promise<void> {
    if (this.isProcessing) return;
    this.isProcessing = true;
    try {
      const jobs = await new Promise<OutboxJobRow[]>((resolve, reject) => {
        this.getDb().all(
          `SELECT * FROM outbox
           WHERE status = 'pending'
             AND attempts < ?
             AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
           ORDER BY id ASC`,
          [MAX_ATTEMPTS, Date.now()],
          (err: Error | null, rows: OutboxJobRow[]) => (err ? reject(err) : resolve(rows || []))
        );
      });

      for (const job of jobs) {
        await this.processJob(job);
      }
    } catch (err) {
      console.error("[Outbox] Error processing queue:", err);
    } finally {
      this.isProcessing = false;
    }
  }

  private async processJob(job: OutboxJobRow): Promise<void> {
    const db = this.getDb();

    await new Promise<void>((resolve) => {
      db.run("UPDATE outbox SET status = 'sending' WHERE id = ?", [job.id], () => resolve());
    });

    let attachments: AttachmentRef[] = [];
    if (job.attachment_paths) {
      try {
        attachments = JSON.parse(job.attachment_paths).map((a: AttachmentRef) => ({
          filename: a.filename,
          path: a.path,
          contentType: a.contentType,
        }));
      } catch { /* corrupted JSON — send without attachments */ }
    }

    const result = await emailSenderController.sendEmail(job.server_name, {
      from: job.from_address || undefined,
      to: job.to_address,
      subject: job.subject || "",
      text: job.content || undefined,
      html: job.html_content || undefined,
      cc: job.cc_address || undefined,
      bcc: job.bcc_address || undefined,
      attachments,
      sentText: job.sent_content || job.content || undefined,
      originalText: job.original_content || undefined,
      translationLanguage: job.translation_language || undefined,
    });

    if (result.success) {
      await new Promise<void>((resolve) => {
        db.run(
          "UPDATE outbox SET status = 'sent', message_id = ?, sent_at = CURRENT_TIMESTAMP, last_error = NULL WHERE id = ?",
          [result.messageId ?? null, job.id],
          () => resolve()
        );
      });
      this.deleteAttachmentFiles(job);
      console.log(`[Outbox] ✅ Mail #${job.id} sent.`);
    } else {
      const attempts = (job.attempts || 0) + 1;
      const failed = attempts >= MAX_ATTEMPTS;
      const delayMs = RETRY_BASE_DELAY_MS * Math.pow(2, attempts - 1);

      await new Promise<void>((resolve) => {
        db.run(
          `UPDATE outbox
           SET status = ?, attempts = ?, next_attempt_at = ?, last_error = ?
           WHERE id = ?`,
          [
            failed ? "failed" : "pending",
            attempts,
            failed ? null : Date.now() + delayMs,
            result.message.slice(0, 1000),
            job.id,
          ],
          () => resolve()
        );
      });
      console.warn(
        `[Outbox] ⚠️ Mail #${job.id} attempt ${attempts}/${MAX_ATTEMPTS} failed${failed ? " — giving up." : ` — retry in ${delayMs / 1000}s.`}`
      );
    }

    this.emitUpdate();
  }

  private deleteAttachmentFiles(row: { id: number; attachment_paths?: string | null }): void {
    if (!row?.attachment_paths) return;
    try {
      const refs: AttachmentRef[] = JSON.parse(row.attachment_paths);
      refs.forEach((r) => {
        if (r.path && fs.existsSync(r.path)) fs.unlinkSync(r.path);
      });
      const dir = path.join(process.cwd(), "data", "outbox", String(row.id));
      if (fs.existsSync(dir)) fs.rmdirSync(dir);
    } catch (err) {
      console.warn("[Outbox] Could not clean up attachment files:", err);
    }
  }

  private emitUpdate(): void {
    this.getDb().get(
      `SELECT
         SUM(CASE WHEN status IN ('pending','sending') THEN 1 ELSE 0 END) as pendingCount,
         SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) as sentCount,
         SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failedCount
       FROM outbox`,
      (err: Error | null, row: OutboxCountRow | undefined) => {
        if (!err && row) {
          socketService.emit("outbox-updated", {
            pending: row.pendingCount || 0,
            sent: row.sentCount || 0,
            failed: row.failedCount || 0,
          });
        }
      }
    );
  }
}

export const outboxService = new OutboxService();