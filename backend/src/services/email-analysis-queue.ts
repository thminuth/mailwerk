import * as cheerio from "cheerio";
import { EmailStorage } from "../controllers/email-storage";
import { DocumentAnalyzerService, DocumentAnalysisResult } from "../document-analyzer";
import { socketService } from "./socket.service";
import { classifyAnalysisError, retryDelayMs } from "./analysis-error";

// ─────────────────────────────────────────────────────────────────────────────
// Pipeline context — shared state passed through all processing steps
// ─────────────────────────────────────────────────────────────────────────────

export interface PipelineContext {
  emailId: number;
  serverName: string;
  content: string;
  htmlContent: string;
  // Populated by analysis step:
  langCode: string;
  analysisResult: DocumentAnalysisResult | null;
  // Populated by translation step:
  translated: boolean;
  // Add more fields here for future steps (e.g. ocrResult, attachmentSummary)
}

// ─────────────────────────────────────────────────────────────────────────────
// Pipeline step interface — implement this to add new processing steps
// ─────────────────────────────────────────────────────────────────────────────

export interface PipelineStep {
  /** Human-readable name for logging */
  name: string;
  /** Return true if this step should run for the given context */
  shouldRun(ctx: PipelineContext): boolean;
  /** Execute the step. May mutate ctx to pass data to later steps. */
  execute(ctx: PipelineContext, storage: EmailStorage): Promise<void>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Step 1: Unified All-in-One Analysis & Translation
// ─────────────────────────────────────────────────────────────────────────────

class AnalyzeStep implements PipelineStep {
  name = "analyze_and_translate";
  private analyzer = new DocumentAnalyzerService();

  shouldRun(_ctx: PipelineContext): boolean {
    return true; // Always runs
  }

  async execute(ctx: PipelineContext, storage: EmailStorage): Promise<void> {
    const result = await this.analyzer.analyze(ctx.content, ctx.htmlContent);

    const langCode = (result.sprache?.code || "").toLowerCase();

    // 1. Analyse-Metadaten in DB speichern (ai_analyzed wird erst am Ende der
    // Pipeline über markEmailAnalyzed() gesetzt, damit Teilfehler retrybar bleiben).
    await storage.updateEmailAiAnalysis(ctx.serverName, ctx.emailId, {
      ai_language_code: langCode || undefined,
      ai_language_name: result.sprache?.name || undefined,
      ai_categories: result.kategorien,
      ai_intention: result.intention,
      ai_action_required: result.aktion?.erforderlich,
      ai_action_description: result.aktion?.beschreibung,
      ai_summary: result.zusammenfassung,
      ai_priority: result.priorität || undefined,
    });

    // 2. Falls Übersetzung im selben Call generiert wurde, direkt mitspeichern.
    // Guards: nie für Deutsch speichern (keine "Übersetzung" ins Deutsche),
    // und nur bei tatsächlich gefülltem Übersetzungstext.
    const translationText = (result.uebersetzung?.text_de || "").trim();
    const translationHtml = (result.uebersetzung?.html_de || "").trim();
    if (langCode !== "de" && result.uebersetzung && (translationText || translationHtml)) {
      await storage.updateEmailTranslation(ctx.serverName, ctx.emailId, {
        translated_content: translationText || undefined,
        translated_html_content: translationHtml || undefined,
      });
      ctx.translated = true;
    }

    ctx.langCode = langCode;
    ctx.analysisResult = result;
    console.log(`[Analyzer] language: ${langCode || "?"}, translated: ${ctx.translated}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Pipeline registry — add new steps here (e.g. new OcrStep())
// Steps run in ORDER. shouldRun() is checked before each step.
// ─────────────────────────────────────────────────────────────────────────────

const PIPELINE_STEPS: PipelineStep[] = [
  new AnalyzeStep(),
  // new OcrStep(),   ← future steps go here
];

interface QueuedJob {
  emailId: number;
  serverName: string;
  /** Attempts already persisted in the DB before this try (0 for a fresh mail). */
  attempts: number;
}

// ─────────────────────────────────────────────────────────────────────────────
// EmailAnalysisQueue — one instance PER SERVER
//
// Decoupled from the sync cycle: the sync only downloads and then triggers
// enqueueDueJobs(). Analysis and retries run asynchronously here, driven by
// DB-persisted state (ai_attempts / ai_next_retry_at) so they survive restarts.
// ─────────────────────────────────────────────────────────────────────────────

export class EmailAnalysisQueue {
  private queue: QueuedJob[] = [];
  private isProcessing = false;
  /** Job currently being processed (already shifted out of `queue`) — needed for dedup. */
  private currentJob: QueuedJob | null = null;
  /** Jobs finished (analyzed) since the last idle transition — feeds the idle event. */
  private processedSinceIdle = 0;
  /** Jobs that exhausted their retry budget since the last idle transition. */
  private failedSinceIdle = 0;
  /** Scheduled async retries, keyed by `${serverName}:${emailId}`. */
  private retryTimers = new Map<string, NodeJS.Timeout>();
  private emailStorage = new EmailStorage();
  private onBecameIdle:
    | ((serverName: string, finishedCount: number, failedCount: number) => void)
    | null = null;

  constructor(
    private serverName: string,
    onBecameIdle?: (serverName: string, finishedCount: number, failedCount: number) => void
  ) {
    this.onBecameIdle = onBecameIdle || null;
  }

  /**
   * Resolvers that should be called when the queue becomes fully idle
   * (queue empty AND not currently processing). Scheduled retry timers do not
   * block idleness — successful mails are reported immediately.
   */
  private idleResolvers: Array<() => void> = [];

  private get isIdle(): boolean {
    return !this.isProcessing && this.queue.length === 0;
  }

  private jobKey(emailId: number): string {
    return `${this.serverName}:${emailId}`;
  }

  /**
   * Returns a Promise that resolves once the queue is idle.
   * If already idle, resolves immediately.
   */
  public waitUntilIdle(): Promise<void> {
    if (this.isIdle) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.idleResolvers.push(resolve);
    });
  }

  /**
   * Number of jobs waiting, in progress, or scheduled for a retry
   * (observability via /api/sync/status).
   */
  public getPendingCount(): number {
    return this.queue.length + (this.isProcessing ? 1 : 0) + this.retryTimers.size;
  }

  /**
   * Scans the DB for due, auto-eligible unanalyzed emails and enqueues them.
   * Non-blocking: processing continues asynchronously afterwards.
   * Returns the number of newly enqueued jobs.
   */
  public async enqueueDueJobs(): Promise<number> {
    try {
      const due = await this.emailStorage.getDueUnanalyzedEmails(this.serverName, Date.now());
      let added = 0;
      for (const email of due) {
        const key = this.jobKey(email.id);
        if (this.retryTimers.has(key)) continue; // retry already scheduled
        if (this.currentJob?.emailId === email.id) continue;
        if (this.queue.some((job) => job.emailId === email.id)) continue;
        this.queue.push({
          emailId: email.id,
          serverName: this.serverName,
          attempts: email.ai_attempts ?? 0,
        });
        added++;
      }

      if (added > 0) {
        console.log(`[Queue:${this.serverName}] ${added} job(s) due — processing.`);
        this.processNext();
      }
      return added;
    } catch (error) {
      console.error(`[Queue:${this.serverName}] Error collecting due jobs:`, error);
      return 0;
    }
  }

  /**
   * Backwards-compatible recovery: enqueue due jobs and wait for the queue.
   * The sync no longer awaits this — analysis runs asynchronously.
   */
  public async recoverUnfinishedJobs(_serverName?: string): Promise<void> {
    await this.enqueueDueJobs();
    return this.waitUntilIdle();
  }

  private async processNext() {
    if (this.isProcessing || this.queue.length === 0) return;

    this.isProcessing = true;
    const currentJob = this.queue.shift()!;
    this.currentJob = currentJob;

    let finished = false;
    try {
      finished = await this.runPipeline(currentJob.emailId, currentJob.serverName);
    } catch (error) {
      console.error(
        `[Queue:${currentJob.serverName}] Pipeline failed for email#${currentJob.emailId}:`,
        (error as Error)?.message || error
      );
      finished = await this.handlePipelineFailure(currentJob, error);
    } finally {
      this.currentJob = null;
      this.isProcessing = false;
    }

    // Count only mails that left the unanalyzed state (success or final failure).
    if (finished) this.processedSinceIdle++;

    if (this.queue.length > 0) {
      setTimeout(() => this.processNext(), 500);
    } else {
      // Queue is now idle — notify all waiters
      const resolvers = this.idleResolvers.splice(0);
      for (const resolve of resolvers) resolve();
      // ... and emit exactly one completion event if work was done
      const count = this.processedSinceIdle;
      const failed = this.failedSinceIdle;
      this.processedSinceIdle = 0;
      this.failedSinceIdle = 0;
      if (count > 0) {
        try {
          this.onBecameIdle?.(currentJob.serverName, count, failed);
        } catch (err) {
          console.error(`[Queue:${currentJob.serverName}] idle hook failed:`, err);
        }
      }
    }
  }

  /**
   * Runs all applicable pipeline steps for one email.
   * Returns true when the mail left the unanalyzed state (analyzed,
   * no-content marking, or error marking), false when there was nothing
   * to do (row vanished). Throws when a step failed (retry path).
   */
  private async runPipeline(emailId: number, serverName: string): Promise<boolean> {
    const dbManager = (await import("../db")).default;
    const db = await dbManager.getServerDb(serverName);

    type EmailContentRow = { content: string; html_content: string; has_text_content: number; has_html_content: number };
    const emailRow = await new Promise<EmailContentRow | null>(
      (resolve, reject) => {
        db.get(
          "SELECT content, html_content, has_text_content, has_html_content FROM emails WHERE id = ?",
          [emailId],
          (err, row: EmailContentRow | undefined) => { if (err) reject(err); else resolve(row || null); }
        );
      }
    );

    if (!emailRow) {
      console.error(`[Pipeline:${serverName}] email#${emailId}: not found in DB — skipping.`);
      return false;
    }

    // Extract plain text (fallback: from HTML)
    let content = emailRow.content;
    if ((!content || content.trim() === "" || content === "(No text content available)") && emailRow.html_content) {
      try {
        const $ = cheerio.load(emailRow.html_content);
        $("style, script").remove();
        content = $.root().text().replace(/\s+/g, " ").trim();
      } catch { /* ignore */ }
    }

    if (!content || content.trim() === "" || content === "(No text content available)") {
      console.log(`[Pipeline:${serverName}] email#${emailId}: no analyzable content — marking done.`);
      await this.emailStorage.updateEmailAiAnalysis(serverName, emailId, {
        ai_intention: "Kein Textinhalt",
        ai_summary: "Diese E-Mail enthält keinen analysierbaren Text.",
      });
      await this.emailStorage.markEmailAnalyzed(serverName, emailId);
      return true;
    }

    // Build shared context for all pipeline steps
    const ctx: PipelineContext = {
      emailId,
      serverName,
      content,
      htmlContent: emailRow.html_content || "",
      langCode: "",
      analysisResult: null,
      translated: false,
    };

    // Run each step in order
    const completedSteps: string[] = [];
    const failedSteps: string[] = [];
    let firstStepError: unknown = null;
    for (const step of PIPELINE_STEPS) {
      if (step.shouldRun(ctx)) {
        try {
          await step.execute(ctx, this.emailStorage);
          completedSteps.push(step.name);
        } catch (err) {
          console.error(`[Pipeline:${serverName}] email#${emailId}: step "${step.name}" threw:`, (err as Error)?.message || err);
          failedSteps.push(step.name);
          if (firstStepError === null) firstStepError = err;
          // Continue to next step — one failed step must not abort the pipeline
        }
      }
    }

    // Any failed step means the content is incomplete → keep the mail
    // unanalyzed so the queue's retry logic runs (ai_analyzed is only set below).
    // Rethrow the ORIGINAL error so it can be classified (e.g. invalid_response).
    if (failedSteps.length > 0) {
      if (firstStepError instanceof Error) {
        throw firstStepError;
      }
      throw new Error(`pipeline step(s) failed for email#${emailId} (${failedSteps.join(", ")})`);
    }

    // Pipeline fully succeeded — now the mail counts as analyzed.
    await this.emailStorage.markEmailAnalyzed(serverName, emailId);

    console.log(`[Pipeline:${serverName}] email#${emailId}: done. Steps: [${completedSteps.join(" → ")}]`);
    return true;
  }

  /**
   * Classifies the failure, persists the reason/attempts/next retry time in
   * the DB and either schedules an asynchronous retry (backoff) or marks the
   * mail as analyzed with an error note once the budget is exhausted.
   *
   * Returns true when the mail left the unanalyzed state (give-up), false when
   * a retry is scheduled (not counted for the idle event yet).
   */
  private async handlePipelineFailure(job: QueuedJob, error: unknown): Promise<boolean> {
    const info = classifyAnalysisError(error);
    const attempts = job.attempts + 1;

    // Give up after the per-error-class attempt budget (or non-retryable errors).
    if (!info.retryable || attempts >= info.maxAttempts) {
      console.error(
        `[Queue:${this.serverName}] email#${job.emailId}: giving up after ${attempts} attempt(s) — ${info.code}: ${info.message}`
      );
      try {
        await this.emailStorage.updateEmailAiAnalysis(this.serverName, job.emailId, {
          ai_intention: "Analysefehler",
          ai_summary: `Die KI-Analyse ist nach ${attempts} Versuch(en) fehlgeschlagen (${info.code}). Mail kann manuell geprüft werden.`,
        });
        await this.emailStorage.markEmailAnalysisGaveUp(this.serverName, job.emailId, {
          attempts,
          code: info.code,
          message: info.message,
        });
      } catch (markErr) {
        console.error(`[Queue:${this.serverName}] email#${job.emailId}: failed to persist give-up state:`, markErr);
      }
      this.failedSinceIdle++;
      return true;
    }

    // Persist the failure so the retry survives restarts, then schedule it.
    const delayMs = retryDelayMs(info, attempts);
    const nextRetryAt = Date.now() + delayMs;
    try {
      await this.emailStorage.markEmailAnalysisFailure(this.serverName, job.emailId, {
        attempts,
        code: info.code,
        message: info.message,
        nextRetryAt,
      });
    } catch (persistErr) {
      // Still schedule the in-memory retry; after a restart the mail is due
      // immediately (ai_next_retry_at stays NULL), so nothing is lost.
      console.error(`[Queue:${this.serverName}] email#${job.emailId}: failed to persist retry state:`, persistErr);
    }

    this.scheduleRetry(job, delayMs);
    console.warn(
      `[Queue:${this.serverName}] email#${job.emailId}: attempt ${attempts}/${info.maxAttempts} failed (${info.code}) — retry in ${Math.round(delayMs / 1000)}s. ${info.message}`
    );
    return false;
  }

  /**
   * Schedules an asynchronous retry. When the timer fires, the DB decides
   * (ai_next_retry_at) whether the mail is due — so duplicate timers or races
   * with the recovery ticker are harmless.
   */
  private scheduleRetry(job: QueuedJob, delayMs: number): void {
    const key = this.jobKey(job.emailId);
    const existing = this.retryTimers.get(key);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.retryTimers.delete(key);
      void this.enqueueDueJobs();
    }, delayMs);
    timer.unref?.();
    this.retryTimers.set(key, timer);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// EmailAnalysisQueueManager — one queue per server
// ─────────────────────────────────────────────────────────────────────────────

class EmailAnalysisQueueManager {
  private queues = new Map<string, EmailAnalysisQueue>();
  private recoveryTimer: NodeJS.Timeout | null = null;

  getQueue(serverName: string): EmailAnalysisQueue {
    if (!this.queues.has(serverName)) {
      this.queues.set(
        serverName,
        new EmailAnalysisQueue(serverName, (finishedServer, finishedCount, failedCount) => {
          // Analysis-complete event: emitted once when a server's queue drains
          // after doing work. This is the only "new mail ready" signal — its
          // content (analysis + translation) is complete.
          console.log(
            `[Queue:${finishedServer}] Analysis complete — ${finishedCount} email(s) ready, ${failedCount} failed.`
          );
          socketService.emit("new-emails", {
            server: finishedServer,
            count: finishedCount,
            failed: failedCount,
          });
        })
      );
    }
    return this.queues.get(serverName)!;
  }

  public getQueueNames(): string[] {
    return [...this.queues.keys()];
  }

  public getPendingCounts(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [name, q] of this.queues) {
      out[name] = q.getPendingCount();
    }
    return out;
  }

  /**
   * Periodic DB-driven recovery: re-enqueues due emails/retries for all
   * servers, independent of the sync cycle and restart-safe
   * (ai_attempts / ai_next_retry_at are persisted per mail).
   */
  public startRecoveryTicker(intervalMs = 60_000): void {
    if (this.recoveryTimer) return;
    const tick = async () => {
      try {
        const servers = await new EmailStorage().getAllServerConfigs();
        for (const server of servers) {
          await this.getQueue(server.name).enqueueDueJobs();
        }
      } catch (error) {
        console.error("[Queue] Recovery ticker failed:", error);
      }
    };
    void tick();
    this.recoveryTimer = setInterval(() => void tick(), intervalMs);
    this.recoveryTimer.unref?.();
    console.log(`[Queue] Async recovery ticker started (${Math.round(intervalMs / 1000)}s).`);
  }

  /**
   * Process all pending analysis jobs across multiple servers (enqueue due
   * jobs, then wait until every queue is idle).
   */
  async processAllPendingJobs(serverNames: string[]): Promise<void> {
    await Promise.all(serverNames.map((name) => this.getQueue(name).enqueueDueJobs()));
    await Promise.all(serverNames.map((name) => this.getQueue(name).waitUntilIdle()));
  }
}

export const emailAnalysisQueueManager = new EmailAnalysisQueueManager();
