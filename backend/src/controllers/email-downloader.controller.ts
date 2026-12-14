import { Request, Response } from "express";
import fs from "fs";
import path from "path";

import { emailAnalysisQueueManager } from "../services/email-analysis-queue";
import { EmailImap } from "./email-imap";
import { EmailStorage } from "./email-storage";
import { AppError, BadRequestError, NotFoundError, ValidationError } from "../utils/errors";
import { ServerConfig } from "../types/config.types";

export class EmailDownloaderController {
  constructor(
    private emailImap: EmailImap,
    private emailStorage: EmailStorage
  ) {}

  // Test setup for directories and database connection
  private async testSetup(): Promise<{ success: boolean; message: string }> {
    const dirs = ["emails", "attachments"].map((dir) =>
      path.join(process.cwd(), "data", dir)
    );

    // console.log("Testing setup...");
    const results = {
      success: true,
      message: "Setup completed successfully",
    };

    // Test directory creation
    dirs.forEach((dir) => {
      try {
        if (!fs.existsSync(dir)) {
          fs.mkdirSync(dir, { recursive: true });
          // console.log(`Created directory: ${dir}`);
        } else {
          // console.log(`Directory exists: ${dir}`);
        }
        // Test write permissions
        const testFile = path.join(dir, ".test");
        fs.writeFileSync(testFile, "test");
        fs.unlinkSync(testFile);
        // console.log(`Directory ${dir} is writable`);
      } catch (err) {
        // console.error(`Error with directory ${dir}:`, err);
        results.success = false;
        results.message += `\nError with directory ${dir}: ${err}`;
      }
    });

    // Test database connection (Master DB)
    try {
      await this.emailStorage.testConnection();
      // console.log("Database connection successful");
    } catch (err) {
      // console.error("Database connection failed:", err);
      results.success = false;
      results.message += `\nDatabase connection failed: ${err}`;
    }

    return results;
  }

  // Controller methods for routes

  /**
   * Helper to get server config from DB
   * Returns extended config including 'name'
   */
  private async getServerConfig(serverName?: string): Promise<ServerConfig> {
    if (serverName) {
      const config = await this.emailStorage.getServerConfigByName(serverName);
      if (!config) {
        throw new Error(`Server configuration '${serverName}' not found`);
      }
      return config;
    }

    // No server name provided: Find default or fallback
    const servers = await this.emailStorage.getAllServerConfigs();

    if (servers.length === 0) {
      throw new Error("No configured email servers found.");
    }

    // 1. Check for explicit default
    let config = servers.find((s: ServerConfig) => s.is_default);

    // 2. If no default and only one server exists, use it
    if (!config && servers.length === 1) {
      config = servers[0];
    }

    // 3. Fallback: Use the first one (optional, based on requirement "if only one server exists")
    // If multiple servers exist and none is default, this might satisfy "default server must be selectable".
    // But strictly speaking, if multiple exist and none is default, we might want to error or pick first.
    // Given the user prompt "if only one server exists is this the default", implying automatic selection.
    if (!config && servers.length > 0) {
      // If multiple servers and no default, pick first? Or error? 
      // User said: "if only one server exists is this the default". 
      // Implicitly: if multiple, one MUST be selected.
      // Let's stick to: if no explicit default, take first one to be safe/usable.
      config = servers[0];
    }

    if (!config) {
      throw new Error("No default server configured.");
    }

    return config;
  }

  /**
   * Check and prepare the environment for email downloading
   */
  async checkSetup(req: Request, res: Response): Promise<void> {
    const result = await this.testSetup();
    res.json(result);
  }

  /**
   * Download emails from a custom mailbox
   */
  async downloadFromMailbox(req: Request, res: Response): Promise<void> {
    const { mailbox } = req.params;
    const serverName = req.query.server as string;
    const config = await this.getServerConfig(serverName);

    const mailboxName = Array.isArray(mailbox) ? mailbox[0] : mailbox;
    if (!mailboxName) {
      throw new BadRequestError("Mailbox parameter is required");
    }
    const result = await this.emailImap.fetchEmailsFromMailbox(mailboxName, config);

    // AI analysis runs asynchronously in the per-server queue (never blocks
    // the download response). The queue reports via 'new-emails' once content
    // is complete.
    emailAnalysisQueueManager.getQueue(config.name).enqueueDueJobs().catch((err) => {
      console.error(`[Download] Error kicking AI analysis for ${config.name}:`, err);
    });

    res.json(result);
  }

  /**
   * Get emails from the database filtered by mailbox
   */
  // Get emails from the database filtered by mailbox
  async getEmailsByMailbox(req: Request, res: Response): Promise<void> {
    const { mailbox } = req.params;

    if (!mailbox) {
      throw new BadRequestError("Mailbox parameter is required");
    }

    // path-to-regexp v8 wildcard returns array of segments, join with '/'
    const mailboxName = Array.isArray(mailbox) ? mailbox.join('/') : mailbox;
    const serverParam = req.params.server || req.query.server;
    const server = (Array.isArray(serverParam) ? serverParam[0] : serverParam) as string | undefined;

    if (!server) {
      throw new BadRequestError("Server parameter is required");
    }

    const page = req.query.page ? parseInt(req.query.page as string, 10) : 1;
    const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 50;

    const result = await this.emailStorage.getEmailsByMailbox(mailboxName, server, page, limit);
    res.json(result);
  }

  /**
   * Full-text search over a server's emails (optionally restricted to a mailbox)
   */
  async searchEmails(req: Request, res: Response): Promise<void> {
    const serverParam = req.params.server || req.query.server;
    const server = (Array.isArray(serverParam) ? serverParam[0] : serverParam) as string | undefined;

    if (!server) {
      throw new BadRequestError("Server parameter is required");
    }

    const searchQuery = (req.query.q as string || "").trim();
    if (!searchQuery) {
      throw new BadRequestError("Search query parameter 'q' is required");
    }

    // Optional mailbox restriction — wildcard param arrives as array of segments
    let mailbox: string | null = null;
    if (req.query.mailbox) {
      const mb = req.query.mailbox as string;
      mailbox = mb;
    }

    const page = req.query.page ? parseInt(req.query.page as string, 10) : 1;
    const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 50;

    const result = await this.emailStorage.searchEmails(server, searchQuery, mailbox, page, limit);
    res.json(result);
  }

  /**
   * Get attachments for a specific email
   */
  async getAttachments(req: Request, res: Response): Promise<void> {
    const emailId = Number(req.params.emailId);
    const serverParam = req.params.server || req.query.server;
    const server = (Array.isArray(serverParam) ? serverParam[0] : serverParam) as string | undefined;

    if (!emailId || isNaN(emailId)) {
      throw new BadRequestError("Valid Email ID is required");
    }

    if (!server) {
      throw new BadRequestError("Server parameter is required");
    }

    const result = await this.emailStorage.getAttachments(emailId, server);
    res.json(result);
  }

  /**
   * Download a specific attachment
   */
  async downloadAttachment(req: Request, res: Response): Promise<void> {
    const attachmentId = Number(req.params.attachmentId);
    const serverParam = req.params.server || req.query.server;
    const server = (Array.isArray(serverParam) ? serverParam[0] : serverParam) as string | undefined;

    if (!attachmentId || isNaN(attachmentId)) {
      throw new BadRequestError("Valid Attachment ID is required");
    }

    if (!server) {
      throw new BadRequestError("Server parameter is required");
    }

    const attachment = await this.emailStorage.getAttachment(attachmentId, server);

    if (!attachment) {
      throw new NotFoundError("Attachment");
    }

    if (!fs.existsSync(attachment.file_path)) {
      throw new NotFoundError("Attachment file on disk");
    }

    res.download(attachment.file_path, attachment.file_name);
  }

  /**
   * Get list of available mailboxes in the database (cache)
   */
  async getAvailableMailboxes(req: Request, res: Response): Promise<void> {
    const serverParam = req.params.server || req.query.server;
    const server = (Array.isArray(serverParam) ? serverParam[0] : serverParam) as string | undefined;

    if (!server) {
      throw new BadRequestError("Server parameter is required");
    }

    const result = await this.emailStorage.getAvailableMailboxes(server);
    res.json(result);
  }


  /**
   * Get all configured servers
   */
  async getConfiguredServers(req: Request, res: Response): Promise<void> {
    const servers = await this.emailStorage.getAllServerConfigs();
    res.json({
      success: true,
      count: servers.length,
      servers: servers.map((s: ServerConfig) => ({
        ...s,
        secure: Boolean(s.secure),
        is_default: Boolean(s.is_default),
        pass: s.password // Compatibility for frontend expecting 'pass'
      }))
    });
  }

  /**
   * Save server configuration
   */
  async saveServerConfig(req: Request, res: Response): Promise<void> {
    const config = req.body;
    // Server config logged only on errors

    // Support both 'password' and 'pass' for backward compatibility
    const password = config.password || config.pass;

    // Detailed validation
    const errors: string[] = [];
    if (!config.name) errors.push("Field 'name' is required");
    if (!config.host) errors.push("Field 'host' is required");
    if (!config.user) errors.push("Field 'user' is required");
    if (!password) errors.push("Field 'password' is required");

    // Validation for SMTP fields (optional but must be complete if provided)
    if (config.smtp_host || config.smtp_port || config.smtp_user || config.smtp_password) {
      if (!config.smtp_host) errors.push("Field 'smtp_host' is required for SMTP");
      if (!config.smtp_port) errors.push("Field 'smtp_port' is required for SMTP");
      if (!config.smtp_user) errors.push("Field 'smtp_user' is required for SMTP");
      if (!config.smtp_password) errors.push("Field 'smtp_password' is required for SMTP");
    }

    if (config.port && isNaN(Number(config.port))) {
      errors.push("Field 'port' must be a valid number");
    }

    if (errors.length > 0) {
      throw new ValidationError(`Validation failed: ${errors.join(", ")}`);
    }

    await this.emailStorage.saveServerConfig({
      id: config.id ? Number(config.id) : undefined,
      name: config.name,
      host: config.host,
      port: Number(config.port) || 993,
      user: config.user,
      password: password,
      secure: config.secure !== false, // Default to true
      is_default: Boolean(config.is_default) === true || config.is_default === 1 || config.is_default === "1",
      smtp_host: config.smtp_host,
      smtp_port: config.smtp_port ? Number(config.smtp_port) : undefined,
      smtp_user: config.smtp_user,
      smtp_password: config.smtp_password,
      smtp_secure: config.smtp_secure !== false, // Default to true if not specified
      mailboxes: Array.isArray(config.mailboxes) ? config.mailboxes : undefined,
    });

    // Trigger full email download in background (fire and forget)
    try {
      const savedConfig = await this.emailStorage.getServerConfigByName(config.name);
      if (savedConfig) {
        // Background download started (silent)
        // Do NOT await, let it run in background
        this.performDownloadAll(savedConfig)
          .then(result => console.log(`Background download for ${config.name} completed. New emails: ${result.totalDownloaded}`))
          .catch(err => console.error(`Background download for ${config.name} failed:`, err));
      }
    } catch (err) {
      console.error("Error initiating background download:", err);
    }

    res.json({
      success: true,
      message: `Server '${config.name}' configuration saved successfully`
    });
  }

  /**
   * Delete server configuration
   */
  async deleteServerConfig(req: Request, res: Response): Promise<void> {
    const { name } = req.params;

    const serverName = Array.isArray(name) ? name[0] : name;
    if (!serverName) {
      throw new BadRequestError("Server name is required");
    }
    const success = await this.emailStorage.deleteServerConfig(serverName);

    if (success) {
      res.json({
        success: true,
        message: `Server '${name}' deleted successfully`
      });
    } else {
      throw new NotFoundError(`Server '${name}'`);
    }
  }
  /**
   * Get list of mailboxes directly from IMAP server
   */
  async getMailboxesOnServer(req: Request, res: Response): Promise<void> {
    const serverName = req.query.server as string;
    const config = await this.getServerConfig(serverName);
    const result = await this.emailImap.listMailboxes(config);
    res.json(result);
  }

  /**
   * Helper to perform global download logic
   */
  private async performDownloadAll(config: ServerConfig): Promise<{ success: boolean, message: string, totalDownloaded: number, details: any[] }> {
    // Mailboxes come exclusively from master.db config — no IMAP fallback
    if (!config.mailboxes || config.mailboxes.length === 0) {
      console.warn(`[Sync] No mailboxes configured in master.db for server "${config.name}" – skipping download.`);
      return {
        success: false,
        message: `No mailboxes configured for server '${config.name}'.`,
        totalDownloaded: 0,
        details: []
      };
    }
    const mailboxes: string[] = config.mailboxes;
    console.log(`[Sync] ${config.name}: mailboxes=${mailboxes.join(', ')}`);
    // Sort by priority
    // Priority (higher index = higher priority): Other < Sent/Drafts < INBOX < Spam/Trash
    const getPriority = (name: string) => {
      const n = name.toUpperCase();
      if (n.includes('DELETED') || n.includes('TRASH') || n.includes('PAPIERKORB') || n.includes('MÜLL')) return 100;
      if (n.includes('SPAM') || n.includes('JUNK')) return 90;
      if (n === 'INBOX') return 80;
      if (n.includes('SENT') || n.includes('GESENDET')) return 70;
      if (n.includes('DRAFT') || n.includes('ENTW')) return 60;
      if (n.includes('ARCHIV')) return 50;
      return 0;
    };
    
    mailboxes.sort((a, b) => getPriority(a) - getPriority(b));
    // Process in priority order (silent)

    // 2. Load already processed message IDs PER MAILBOX so multi-folder / self-sent emails stay in each folder
    const existingRows = await this.emailStorage.getMessageIdsWithMailbox(config.name);
    const existingByMailbox = new Map<string, Set<string>>();
    for (const row of existingRows) {
      const key = String(row.mailbox || "").toUpperCase();
      if (!existingByMailbox.has(key)) {
        existingByMailbox.set(key, new Set<string>());
      }
      if (row.message_id) {
        existingByMailbox.get(key)!.add(row.message_id);
      }
    }
    console.log(`[Sync] Starting download: ${config.name} (${existingRows.length} existing email rows)...`);

    // 3. Iterate and Download — collect server message IDs per mailbox
    const results: any[] = [];
    let totalDownloaded = 0;
    const serverIdsByMailbox = new Map<string, Set<string>>();

    for (const mailbox of mailboxes) {
      const mbKey = mailbox.toUpperCase();
      const mailboxProcessedIds = existingByMailbox.get(mbKey) ?? new Set<string>();
      existingByMailbox.set(mbKey, mailboxProcessedIds);
      try {
        const downloadResult = await this.emailImap.fetchEmailsFromMailbox(mailbox, config, mailboxProcessedIds);
        results.push({
          mailbox,
          ...downloadResult
        });
        totalDownloaded += downloadResult.downloadedCount;

        if (downloadResult.success) {
          serverIdsByMailbox.set(mbKey, new Set(downloadResult.serverMessageIds));
        }
      } catch (err: any) {
        console.error(`Error downloading from ${mailbox}:`, err);
        results.push({
          mailbox,
          success: false,
          message: err.message,
          downloadedCount: 0
        });
      }
    }

    // 4. POST-DOWNLOAD SYNC: Delete only rows that no longer exist in THEIR OWN mailbox.
    // Only mailboxes read SUCCESSFULLY take part.
    try {
      const dbEmails = await this.emailStorage.getMessageIdsWithMailbox(config.name);
      const failedUpper = new Set(
        results.filter((r: any) => !r.success).map((r: any) => String(r.mailbox || "").toUpperCase())
      );

      const deletedRowIds = dbEmails
        .filter(e => {
          const mbKey = String(e.mailbox || "").toUpperCase();
          if (failedUpper.has(mbKey)) return false;
          const serverIds = serverIdsByMailbox.get(mbKey);
          if (!serverIds) return false;
          return !serverIds.has(e.message_id);
        })
        .map(e => e.id);

      if (deletedRowIds.length > 0) {
        const deletedCount = await this.emailStorage.deleteEmailsByIds(config.name, deletedRowIds);
        console.log(`[Sync] Removed ${deletedCount} deleted email rows from DB.`);
      } else {
        console.log(`[Sync] DB is in sync — no deletions detected.`);
      }
    } catch (syncErr) {
      console.error(`[Sync] Error during post-download sync:`, syncErr);
    }

    return {
      success: true,
      message: `Completed global download for server '${config.name}'. Total new emails: ${totalDownloaded}`,
      totalDownloaded,
      details: results
    };
  }

  async downloadAllEmails(req: Request, res: Response): Promise<void> {
    const serverName = req.query.server as string;
    // Download start logged in performDownloadAll
    const config = await this.getServerConfig(serverName);

    const result = await this.performDownloadAll(config);

    // AI analysis runs asynchronously in the per-server queue (never blocks
    // the download response). The queue reports via 'new-emails' once content
    // is complete.
    emailAnalysisQueueManager.getQueue(config.name).enqueueDueJobs().catch((err: any) => {
      console.error(`[Background] Error kicking AI analysis for server ${config.name}:`, err);
    });

    res.json(result);
  }

  /**
   * Delete a single email from both local DB/Filesystem and IMAP Server
   */
  async deleteEmail(req: Request, res: Response): Promise<void> {
    const { emailId } = req.params;
    const serverParam = req.params.server || req.query.server;
    const serverName = (Array.isArray(serverParam) ? serverParam[0] : serverParam) as string | undefined;

    if (!emailId || isNaN(Number(emailId))) {
      throw new BadRequestError("Valid Email ID is required");
    }

    if (!serverName) {
      throw new BadRequestError("Server parameter is required");
    }

    // 1. Fetch email from DB to get uid, message_id and mailbox
    const email = await this.emailStorage.getEmailById(serverName, Number(emailId));
    if (!email || !email.message_id || !email.mailbox) {
      throw new NotFoundError("Email");
    }

    const uid = email.uid;

    if (!uid) {
      // If it's an old email without a UID, we can't reliably delete it via IMAP right now without fetching again
      console.warn(`[Delete] Email ID ${emailId} corresponds to an old record without an IMAP UID. Cannot delete from IMAP server.`);
      throw new BadRequestError("Cannot delete this email from the server because it was downloaded before the system supported IMAP UIDs.");
    }

    // Attempting IMAP delete (logged in email-imap.ts)

    // 2. Fetch server config for IMAP connection
    const config = await this.getServerConfig(serverName);

    // 3. Delete from IMAP Server
    const imapResult = await this.emailImap.deleteEmail(email.mailbox, uid, config);
    if (!imapResult.success) {
      console.error(`[Delete] Failed to delete from IMAP: ${imapResult.message}`);
      throw new AppError(`Failed to delete from email server: ${imapResult.message}`, 500);
    }

    // IMAP delete succeeded — now deleting locally

    // 4. Delete locally (DB records + physical files)
    const localResult = await this.emailStorage.deleteSingleEmail(serverName, Number(emailId));
    if (!localResult) {
      console.warn(`[Delete] IMAP deletion succeeded, but local deletion reported failure or no rows affected.`);
    }

    res.json({
      success: true,
      message: "Email wurde erfolgreich gelöscht."
    });
  }

  /**
   * Shared handler for read/flag state updates.
   * Updates the local DB first (source of truth for the UI), then syncs the
   * corresponding IMAP system flag on a best-effort basis.
   */
  private async handleEmailStateUpdate(
    req: Request,
    res: Response,
    type: "read" | "flag"
  ): Promise<void> {
    const { emailId } = req.params;
    const serverParam = req.params.server || req.query.server;
    const serverName = (Array.isArray(serverParam) ? serverParam[0] : serverParam) as string | undefined;

    if (!emailId || isNaN(Number(emailId))) {
      throw new BadRequestError("Valid Email ID is required");
    }
    if (!serverName) {
      throw new BadRequestError("Server parameter is required");
    }

    const bodyField = type === "read" ? "isRead" : "isFlagged";
    const newState = req.body?.[bodyField];
    if (typeof newState !== "boolean") {
      throw new ValidationError(`Body field '${bodyField}' must be a boolean`);
    }

    // 1. Fetch email to get uid + mailbox for IMAP sync
    const email = await this.emailStorage.getEmailById(serverName, Number(emailId));
    if (!email) {
      throw new NotFoundError("Email");
    }

    // 2. Update local DB first
    const localOk = type === "read"
      ? await this.emailStorage.setEmailReadState(serverName, Number(emailId), newState)
      : await this.emailStorage.setEmailFlagState(serverName, Number(emailId), newState);

    if (!localOk) {
      throw new NotFoundError("Email");
    }

    // 3. Best-effort IMAP flag sync (local state stays even if IMAP fails)
    let imapSynced = false;
    if (email.uid && email.mailbox) {
      try {
        const config = await this.getServerConfig(serverName);
        const imapResult = await this.emailImap.setMessageFlag(
          email.mailbox,
          email.uid,
          type === "read" ? "\\Seen" : "\\Flagged",
          newState,
          config
        );
        imapSynced = imapResult.success;
        if (!imapResult.success) {
          console.warn(`[State] IMAP ${type} sync failed: ${imapResult.message}`);
        }
      } catch (err: any) {
        console.error(`[State] Error syncing ${type} state to IMAP:`, err?.message || err);
      }
    } else {
      console.warn(`[State] Email ID ${emailId} has no IMAP uid/mailbox — syncing local state only.`);
    }

    res.json({
      success: true,
      message: type === "read"
        ? (newState ? "E-Mail als gelesen markiert." : "E-Mail als ungelesen markiert.")
        : (newState ? "Stern gesetzt." : "Stern entfernt."),
      imapSynced
    });
  }

  /**
   * Mark an email as read or unread
   */
  async markEmailRead(req: Request, res: Response): Promise<void> {
    await this.handleEmailStateUpdate(req, res, "read");
  }

  /**
   * Flag or unflag an email
   */
  async markEmailFlagged(req: Request, res: Response): Promise<void> {
    await this.handleEmailStateUpdate(req, res, "flag");
  }

  /**
   * Move an email to another mailbox (IMAP move + local DB update)
   */
  async moveEmailToMailbox(req: Request, res: Response): Promise<void> {
    const { emailId } = req.params;
    const serverParam = req.params.server || req.query.server;
    const serverName = (Array.isArray(serverParam) ? serverParam[0] : serverParam) as string | undefined;

    if (!emailId || isNaN(Number(emailId))) {
      throw new BadRequestError("Valid Email ID is required");
    }
    if (!serverName) {
      throw new BadRequestError("Server parameter is required");
    }

    const targetMailbox = req.body?.targetMailbox;
    if (!targetMailbox || typeof targetMailbox !== "string") {
      throw new ValidationError("Body field 'targetMailbox' must be a non-empty string");
    }

    // 1. Fetch email to get message_id + uid + source mailbox
    const email = await this.emailStorage.getEmailById(serverName, Number(emailId));
    if (!email || !email.message_id || !email.mailbox) {
      throw new NotFoundError("Email");
    }

    if (email.mailbox === targetMailbox) {
      throw new BadRequestError("Email is already in the target mailbox");
    }

    // 2. Move on the IMAP server first (source of truth)
    const config = await this.getServerConfig(serverName);
    if (!email.uid) {
      throw new BadRequestError(
        "Cannot move this email because it was downloaded before the system supported IMAP UIDs."
      );
    }

    const imapResult = await this.emailImap.moveEmail(email.mailbox, email.uid, targetMailbox, config);
    if (!imapResult.success) {
      throw new AppError(`Failed to move email on server: ${imapResult.message}`, 500);
    }

    // 3. Update local DB (scoped by row ID so copies in other folders are preserved)
    try {
      await this.emailStorage.updateEmailMailboxById(serverName, Number(emailId), targetMailbox);
    } catch (err) {
      console.error(`[Move] IMAP move succeeded, but local DB update failed:`, err);
      throw new AppError("Email was moved on the server, but the local database could not be updated.", 500);
    }

    res.json({
      success: true,
      message: `E-Mail wurde nach '${targetMailbox}' verschoben.`
    });
  }
}

