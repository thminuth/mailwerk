import { EventEmitter } from "events";
import * as fs from "fs";
import { ImapFlow } from "imapflow";
import { ParsedMail, simpleParser } from "mailparser";
import * as path from "path";
import { EmailStorage } from "./email-storage";
import { shouldStoreEmailFiles } from "../utils/email-file-storage";

export class EmailImap extends EventEmitter {
  private emailStorage: EmailStorage;

  constructor() {
    super();
    this.emailStorage = new EmailStorage();
  }

  // Utility function for logging progress
  private logProgress(current: number, total: number, message: string): void {
    const percentage = ((current / total) * 100).toFixed(1);
    console.log(`[${percentage}%] ${message}`);
  }

  // Main function to fetch emails from a specific mailbox
  async fetchEmailsFromMailbox(
    mailbox: string,
    serverConfig: {
      name: string;
      host: string;
      port: number;
      user: string;
      password: string;
      secure?: boolean;
    },
    externalProcessedIdsSet?: Set<string>
  ): Promise<{ success: boolean; message: string; downloadedCount: number; serverMessageIds: string[] }> {
    // Initialize counters and variables
    let downloadedCount = 0;
    let skippedCount = 0;
    let failedCount = 0;
    const serverName = serverConfig.name;
    const serverMessageIds: string[] = []; // Collect ALL message IDs found on server
    // JSON/HTML snapshots are a development aid. Attachment files are always needed.
    const storeEmailFiles = shouldStoreEmailFiles();

    // Create necessary directories with error checking
    // Sanitize mailbox name to be safe for filesystem
    const safeMailboxName = mailbox.replace(/[^a-z0-9_\-\.]/gi, '_');
    const emailDir = path.join(process.cwd(), "data", serverName, "emails", safeMailboxName);
    const attachmentDir = path.join(process.cwd(), "data", serverName, "attachments", safeMailboxName);
    const htmlDir = path.join(process.cwd(), "data", serverName, "html", safeMailboxName);

    const dirsToCreate = storeEmailFiles ? [attachmentDir, emailDir, htmlDir] : [attachmentDir];
    dirsToCreate.forEach((dir) => {
      try {
        if (!fs.existsSync(dir)) {
          fs.mkdirSync(dir, { recursive: true });
        }
      } catch (err) {
        return {
          success: false,
          message: `Error creating directory ${dir}: ${err}`,
          downloadedCount: 0,
          serverMessageIds: [],
        };
      }
    });

    // 1. Load or use existing IDs for THIS mailbox into a Set for O(1) lookup
    // Scoped per mailbox so multi-label / self-sent emails (e.g. INBOX + Sent) are kept in each folder.
    let processedIdsSet: Set<string>;
    if (externalProcessedIdsSet) {
      processedIdsSet = externalProcessedIdsSet;
    } else {
      try {
        const ids = await this.emailStorage.getProcessedMessageIds(serverName, mailbox);
        processedIdsSet = new Set(ids);
      } catch (err) {
        return {
          success: false,
          message: `Error getting processed message IDs: ${err}`,
          downloadedCount: 0,
          serverMessageIds: [],
        };
      }
    }

    const client = new ImapFlow({
      host: serverConfig.host,
      port: serverConfig.port,
      secure: serverConfig.secure ?? true,
      auth: {
        user: serverConfig.user,
        pass: serverConfig.password,
      },
      logger: false,
      tls: { rejectUnauthorized: false },
      connectionTimeout: 600000, // 10 minutes to allow for long translation times
    });

    try {
      await client.connect();
      // console.log("Connected to IMAP server");

      const lock = await client.getMailboxLock(mailbox);
      try {
        const mailboxInfo = client.mailbox;
        if (!mailboxInfo || typeof mailboxInfo === "boolean") {
          return {
            success: false,
            message: "Failed to retrieve mailbox information",
            downloadedCount: 0,
            serverMessageIds: [],
          };
        }

        console.log(`[IMAP:${serverName}:${mailbox}] ${mailboxInfo.exists} messages total.`);

        // Get all message UIDs. An empty mailbox (exists === 0) is a valid
        // state, NOT a failure — return success with empty IDs so deletion
        // detection can clean up stale local rows.
        const searchResult = await client.search({});
        const messageList: number[] = (searchResult as number[]) || [];
        if (messageList.length === 0) {
          if (mailboxInfo.exists && mailboxInfo.exists > 0) {
            console.warn(`[IMAP:${serverName}:${mailbox}] Server reports ${mailboxInfo.exists} messages but search returned 0.`);
            return {
              success: false,
              message: "Fehler beim Suchen nach Nachrichten.",
              downloadedCount: 0,
              serverMessageIds: [],
            };
          }
          console.log(`[IMAP:${serverName}:${mailbox}] Mailbox is empty (0 messages).`);
          return {
            success: true,
            message: "Mailbox is empty, nothing to download.",
            downloadedCount: 0,
            serverMessageIds: [],
          };
        }

        // Phase 1: fetch envelopes to identify missing emails
        const missingUids: number[] = [];
        const metadataBatchSize = 1000;
        for (let i = 0; i < messageList.length; i += metadataBatchSize) {
          const batch = messageList.slice(i, i + metadataBatchSize);
          const uidSequence = batch.join(',');

          for await (const msg of client.fetch(uidSequence, { envelope: true })) {
            const rawId = msg.envelope?.messageId || `uid-${msg.uid}`;
            const messageId = rawId.trim();

            // Track ALL message IDs found on server for sync
            serverMessageIds.push(messageId);

            if (!processedIdsSet.has(messageId)) {
              missingUids.push(msg.uid);
            } else {
              skippedCount++;
            }
          }
        }

        if (missingUids.length > 0) {
          console.log(`[IMAP:${serverName}] ${mailbox}: ${missingUids.length} new, ${skippedCount} skipped (${mailboxInfo.exists} total).`);
        }

        // --- PHASE 2: Download missing emails ---
        const downloadBatchSize = 25; // Smaller batch for full source download

        for (let i = 0; i < missingUids.length; i += downloadBatchSize) {
          const batch = missingUids.slice(i, i + downloadBatchSize);
          const uidSequence = batch.join(',');

          try {
            for await (const message of client.fetch(uidSequence, {
              envelope: true,
              source: true,
              bodyStructure: true,
              uid: true // Request UID in response
            }, { uid: true } // Interpret range as UIDs
            )) {
              try {
                const uid = message.uid;
                const rawId = message.envelope?.messageId || `uid-${uid}`;
                const messageId = rawId.trim();

                if (processedIdsSet.has(messageId)) {
                  skippedCount++;
                  continue;
                }

                // Parse email
                let parsedEmail: ParsedMail;
                try {
                  parsedEmail = await simpleParser(message.source as Buffer);
                } catch (err) {
                  failedCount++;
                  continue;
                }

                const plainTextContent = parsedEmail.text || "";
                const hasTextContent = !!plainTextContent.trim();

                // HTML content
                const htmlContent = parsedEmail.html || "";
                const hasHtmlContent = !!htmlContent.trim();

                // HTML is stored in the DB; optional JSON/HTML snapshots are
                // written below only when STORE_EMAIL_FILES is enabled.

                // Flags: read/flagged status
                const flags = message.flags ? Array.from(message.flags) : [];
                const isRead = flags.includes("\\Seen");
                const isFlagged = flags.includes("\\Flagged");

                // Sender details
                const fromName = message.envelope?.from?.[0]?.name || "";

                // Recipients as JSON strings
                const toAddress = JSON.stringify(message.envelope?.to || []);
                const ccAddress = JSON.stringify(message.envelope?.cc || []);
                const bccAddress = JSON.stringify(message.envelope?.bcc || []);

                // Threading / Reply info (Priority 2)
                const replyTo = message.envelope?.replyTo?.[0]?.address || "";
                const inReplyTo = parsedEmail.inReplyTo || "";
                const referencesIds = parsedEmail.references
                  ? (Array.isArray(parsedEmail.references) ? parsedEmail.references.join(" ") : String(parsedEmail.references))
                  : "";

                // Attachment flag
                const hasAttachments = (parsedEmail.attachments?.length || 0) > 0;

                // Optional JSON/HTML snapshot (development aid)
                const mailserver = serverName;
                let jsonFileName = "";
                let jsonFilePath: string | null = null;
                let emailJsonData: Record<string, unknown> | null = null;

                if (storeEmailFiles) {
                  jsonFileName = `email_${Date.now()}.json`;
                  jsonFilePath = path.join(emailDir, jsonFileName);
                  emailJsonData = {
                    messageId,
                    uid,
                    from: message.envelope?.from?.[0]?.address || "",
                    fromName,
                    toAddress,
                    ccAddress,
                    bccAddress,
                    subject: message.envelope?.subject || "",
                    date: message.envelope?.date || "",
                    mailbox,
                    flags: message.flags,
                    hasTextContent,
                    textContent: plainTextContent,
                    htmlContent: htmlContent,
                    replyTo,
                    inReplyTo,
                    referencesIds,
                    mailserver
                  };
                }

                // Object for DB save
                const emailData = {
                  messageId,
                  uid,
                  from: message.envelope?.from?.[0]?.address || "",
                  fromName,
                  toAddress,
                  ccAddress,
                  bccAddress,
                  subject: message.envelope?.subject || "",
                  date: message.envelope?.date || new Date(),
                  content: plainTextContent,
                  htmlContent: htmlContent,
                  mailbox,
                  hasTextContent,
                  hasHtmlContent,
                  hasAttachments,
                  isRead,
                  isFlagged,
                  replyTo,
                  inReplyTo,
                  referencesIds,
                  jsonFilePath,
                  mailserver
                };

                // Optional filesystem snapshot — failures must not block the DB save.
                if (storeEmailFiles && jsonFilePath && emailJsonData) {
                  try {
                    fs.writeFileSync(jsonFilePath, JSON.stringify(emailJsonData, null, 2));

                    if (hasHtmlContent && htmlContent) {
                      const htmlFileName = jsonFileName.replace('.json', '.html');
                      const htmlFilePath = path.join(htmlDir, htmlFileName);
                      fs.writeFileSync(htmlFilePath, htmlContent);
                    }
                  } catch (err: any) {
                    console.error("Error saving email to filesystem:", err);
                  }
                }

                // DB save
                try {
                  const emailId = await this.emailStorage.saveEmailToDb(emailData);
                  downloadedCount++;
                  processedIdsSet.add(messageId);

                  const isInbox = mailbox.toUpperCase() === "INBOX";
                  if (isInbox && message.bodyStructure && parsedEmail.attachments?.length > 0) {
                    // Keep all attachments incl. images (scanned docs/photos for OCR).
                    // Only inline/embedded images (no filename, referenced via cid:) are dropped.
                    const validAttachments = parsedEmail.attachments.filter(a => {
                      const ct = (a.contentType || '').toLowerCase();
                      if (ct.startsWith("image/")) {
                        const disp = (a.contentDisposition || '').toLowerCase();
                        if (disp === 'inline') return false;
                        if (!a.filename && a.contentId) return false;
                      }
                      return true;
                    });
                    for (let att of validAttachments) {
                      const uniqueName = `${Date.now()}_${att.filename || 'unnamed'}`;
                      const attPath = path.join(attachmentDir, uniqueName);
                      fs.writeFileSync(attPath, att.content);
                      await this.emailStorage.saveAttachmentToDb(serverName, emailId, att.filename || "unnamed", attPath, att.contentType);
                    }
                  }

                } catch (err: any) {
                  if (err.code === 'SQLITE_CONSTRAINT') {
                    processedIdsSet.add(messageId);
                    skippedCount++;
                  } else {
                    console.error("Error saving to DB:", err);
                    failedCount++;
                  }
                }

              } catch (err) {
                failedCount++;
              }
            }
          } catch (err) {
            console.error("Error fetching batch:", err);
          }
        }
      } finally {
        lock.release();
      }

      return {
        success: true,
        message: `${mailbox}: +${downloadedCount} new (skipped ${skippedCount}, failed ${failedCount})`,
        downloadedCount,
        serverMessageIds,
      };
    } catch (err: any) {
      console.error(`[IMAP:${mailbox}] Error:`, err.message);
      return {
        success: false,
        message: `IMAP error: ${err.message}`,
        downloadedCount,
        serverMessageIds,
      };
    } finally {
      await client.logout();
    }
  }

  // List all available mailboxes on the server
  async listMailboxes(
    serverConfig: {
      host: string;
      port: number;
      user: string;
      password: string;
      secure?: boolean;
    }
  ): Promise<{ success: boolean; mailboxes: string[]; message: string }> {
    const client = new ImapFlow({
      host: serverConfig.host,
      port: serverConfig.port,
      secure: serverConfig.secure ?? true,
      auth: {
        user: serverConfig.user,
        pass: serverConfig.password,
      },
      logger: false,
      tls: {
        rejectUnauthorized: false
      },
      connectionTimeout: 30000,
    });

    try {
      await client.connect();
      const mailboxes = await client.list();
      const mailboxNames = mailboxes.map((mb) => mb.path);
      return {
        success: true,
        mailboxes: mailboxNames,
        message: `Successfully retrieved ${mailboxNames.length} mailboxes`,
      };
    } catch (err: any) {
      console.error(`[IMAP:listMailboxes] ${serverConfig.host}:${serverConfig.port} user=${serverConfig.user}:`, {
        message: err?.message,
        code: err?.code,
        responseStatus: err?.responseStatus,
        responseText: err?.responseText,
        authenticationFailed: err?.authenticationFailed,
      });
      const detail = err?.responseText || err?.code || err?.message || "Unknown error";
      return {
        success: false,
        mailboxes: [],
        message: `IMAP error: ${err?.message || "Command failed"} (${detail})`,
      };
    } finally {
      await client.logout();
    }
  }

  // Delete an email from the IMAP server by UID
  async deleteEmail(
    mailbox: string,
    uid: number,
    serverConfig: {
      host: string;
      port: number;
      user: string;
      password: string;
      secure?: boolean;
    }
  ): Promise<{ success: boolean; message: string }> {
    const client = new ImapFlow({
      host: serverConfig.host,
      port: serverConfig.port,
      secure: serverConfig.secure ?? true,
      auth: {
        user: serverConfig.user,
        pass: serverConfig.password,
      },
      logger: false,
      tls: {
        rejectUnauthorized: false
      },
      connectionTimeout: 30000,
    });

    try {
      await client.connect();
      const lock = await client.getMailboxLock(mailbox);
      try {
        // Deleting message via IMAP (silent)

        // messageDelete automatically adds \Deleted flag and expunges
        await client.messageDelete(uid.toString(), { uid: true });

        return {
          success: true,
          message: `Successfully deleted email from IMAP server.`
        };
      } finally {
        lock.release();
      }
    } catch (err: any) {
      console.error(`[IMAP] Error deleting email:`, err);
      return {
        success: false,
        message: `IMAP error during deletion: ${err.message}`
      };
    } finally {
      await client.logout();
    }
  }

  /**
   * Add or remove an IMAP system flag (e.g. \\Seen, \\Flagged) on a message by UID.
   */
  async setMessageFlag(
    mailbox: string,
    uid: number,
    flag: "\\Seen" | "\\Flagged",
    add: boolean,
    serverConfig: {
      host: string;
      port: number;
      user: string;
      password: string;
      secure?: boolean;
    }
  ): Promise<{ success: boolean; message: string }> {
    const client = new ImapFlow({
      host: serverConfig.host,
      port: serverConfig.port,
      secure: serverConfig.secure ?? true,
      auth: {
        user: serverConfig.user,
        pass: serverConfig.password,
      },
      logger: false,
      tls: {
        rejectUnauthorized: false
      },
      connectionTimeout: 30000,
    });

    try {
      await client.connect();
      const lock = await client.getMailboxLock(mailbox);
      try {
        if (add) {
          await client.messageFlagsAdd(uid.toString(), [flag], { uid: true });
        } else {
          await client.messageFlagsRemove(uid.toString(), [flag], { uid: true });
        }

        return {
          success: true,
          message: `Successfully ${add ? "added" : "removed"} flag ${flag} on IMAP server.`
        };
      } finally {
        lock.release();
      }
    } catch (err: any) {
      console.error(`[IMAP] Error setting flag ${flag}:`, err);
      return {
        success: false,
        message: `IMAP error while setting flag: ${err.message}`
      };
    } finally {
      await client.logout();
    }
  }

  /**
   * Move a message from one mailbox to another on the IMAP server by UID.
   */
  async moveEmail(
    mailbox: string,
    uid: number,
    targetMailbox: string,
    serverConfig: {
      host: string;
      port: number;
      user: string;
      password: string;
      secure?: boolean;
    }
  ): Promise<{ success: boolean; message: string }> {
    const client = new ImapFlow({
      host: serverConfig.host,
      port: serverConfig.port,
      secure: serverConfig.secure ?? true,
      auth: {
        user: serverConfig.user,
        pass: serverConfig.password,
      },
      logger: false,
      tls: {
        rejectUnauthorized: false
      },
      connectionTimeout: 30000,
    });

    try {
      await client.connect();

      // Verify target mailbox exists before moving
      const lock = await client.getMailboxLock(mailbox);
      try {
        const targetInfo = await client.mailboxOpen(targetMailbox).catch(() => null);
        if (!targetInfo || typeof targetInfo === "boolean") {
          return {
            success: false,
            message: `Target mailbox '${targetMailbox}' does not exist on the IMAP server.`
          };
        }
        await client.messageMove(uid.toString(), targetMailbox, { uid: true });

        return {
          success: true,
          message: `Successfully moved email to '${targetMailbox}'.`
        };
      } finally {
        lock.release();
      }
    } catch (err: any) {
      console.error(`[IMAP] Error moving email to ${targetMailbox}:`, err);
      return {
        success: false,
        message: `IMAP error while moving email: ${err.message}`
      };
    } finally {
      await client.logout();
    }
  }
}
