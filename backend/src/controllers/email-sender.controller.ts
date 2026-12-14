import nodemailer from "nodemailer";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const MailComposer = require("nodemailer/lib/mail-composer");
import { ImapFlow } from "imapflow";
import { EmailStorage } from "./email-storage";
import { EmailImap } from "./email-imap";
import { ServerConfig } from "../types/config.types";
import { socketService } from "../services/socket.service";

export interface EmailOptions {
  from?: string;
  to: string;
  subject: string;
  text?: string;
  html?: string;
  cc?: string;
  bcc?: string;
  attachments?: {
    filename: string;
    path?: string;
    content?: string | Buffer;
    contentType?: string;
  }[];
  sentText?: string;
  originalText?: string;
  translationLanguage?: string;
}

/**
 * Builds simple, escaped HTML from plain text so that paragraphs and line
 * breaks survive in HTML-capable mail clients.
 */
function plainTextToHtml(text: string): string {
  const escaped = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

  return escaped
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${paragraph.replace(/\n/g, "<br>")}</p>`)
    .join("");
}

export class EmailSenderController {
  constructor(
    private emailStorage: EmailStorage,
    private emailImap?: EmailImap,
  ) {}

  /**
   * Appends the sent message to the server's IMAP Sent folder (unless Gmail,
   * which saves SMTP-submitted messages automatically) and triggers an
   * immediate sync of that folder so the UI updates right away.
   */
  private async appendAndSyncSentMail(
    config: ServerConfig,
    mailOptions: Record<string, any>,
    sentMailOptions: Record<string, any>,
    messageId: string,
  ): Promise<void> {
    if (!config.host || !config.user || !config.password) {
      return;
    }

    const isGmail =
      config.host.toLowerCase().includes("gmail.com") ||
      (config.smtp_host || "").toLowerCase().includes("gmail.com");

    const client = new ImapFlow({
      host: config.host,
      port: config.port || 993,
      secure: config.secure ?? true,
      auth: {
        user: config.user,
        pass: config.password,
      },
      logger: false,
      tls: { rejectUnauthorized: false },
      connectionTimeout: 30000,
    });

    let sentMailbox: string | undefined;

    try {
      await client.connect();
      const list = await client.list();
      const configuredSet = new Set(config.mailboxes || []);

      // 1. Prefer mailbox with \Sent special-use flag that is also in configured mailboxes
      const specialConfigured = list.find(
        (mb) => mb.specialUse === "\\Sent" && configuredSet.has(mb.path),
      );
      // 2. Any mailbox with \Sent special-use flag
      const specialAny = list.find((mb) => mb.specialUse === "\\Sent");
      // 3. Fallback by common Sent mailbox names
      const sentRegex = /^(sent items|sent|inviata|gesendet|\[gmail\]\/sent mail|\[gmail\]\/gesendet|inbox\.sent|inbox\.inviata)$/i;
      const fallbackConfigured = (config.mailboxes || []).find((m) => sentRegex.test(m));
      const fallbackList = list.find((mb) => sentRegex.test(mb.path))?.path;

      sentMailbox =
        specialConfigured?.path ||
        specialAny?.path ||
        fallbackConfigured ||
        fallbackList;

      if (!sentMailbox) {
        console.warn(`[Sender] Could not determine Sent mailbox for server '${config.name}'`);
        return;
      }

      if (!isGmail) {
        const rawMessage: Buffer = await new MailComposer({
          ...sentMailOptions,
          messageId,
          date: new Date(),
        })
          .compile()
          .build();

        await client.append(sentMailbox, rawMessage, ["\\Seen"]);
        console.log(`[Sender] 📥 Appended sent mail (${messageId}) to '${sentMailbox}' on '${config.name}'`);
      }
    } catch (err: any) {
      console.warn(`[Sender] IMAP append to Sent mailbox failed for '${config.name}':`, err?.message || err);
    } finally {
      await client.logout().catch(() => {});
    }

    if (sentMailbox && this.emailImap) {
      try {
        const syncResult = await this.emailImap.fetchEmailsFromMailbox(sentMailbox, config);
        if (syncResult.downloadedCount > 0) {
          socketService.emit("new-emails", {
            server: config.name,
            count: syncResult.downloadedCount,
          });
        }
      } catch (syncErr: any) {
        console.warn(`[Sender] Immediate sync of '${sentMailbox}' failed for '${config.name}':`, syncErr?.message || syncErr);
      }

      // For accounts where the IMAP copy contains only the sent translation
      // (e.g. Gmail auto-save), persist the combined display text in the DB.
      if (messageId && sentMailOptions.text && sentMailOptions.text !== mailOptions.text) {
        try {
          await this.emailStorage.updateEmailContentByMessageId(
            config.name,
            messageId,
            sentMailOptions.text,
            sentMailOptions.html,
            sentMailbox,
          );
        } catch (updateErr: any) {
          console.warn(`[Sender] Could not update sent email content for '${config.name}':`, updateErr?.message || updateErr);
        }
      }
    }
  }

  /**
   * Send an email using the specified server configuration.
   * If no server name is provided, tries to use the default server.
   */
  async sendEmail(
    serverName: string | undefined,
    emailOptions: EmailOptions,
  ): Promise<{ success: boolean; messageId?: string; message: string }> {
    try {
      let config: ServerConfig | null | undefined;

      if (serverName) {
        config = await this.emailStorage.getServerConfigByName(serverName);
        if (!config) {
          throw new Error(`Server configuration '${serverName}' not found`);
        }
      } else {
        // Find default server
        const servers = await this.emailStorage.getAllServerConfigs();
        config = servers.find((s) => s.is_default);
        if (!config) {
          // If no default, just take the first one
          config = servers[0];
        }

        if (!config) {
          throw new Error("No email server configuration found");
        }
      }

      // Check if SMTP settings are present
      if (
        !config.smtp_host ||
        !config.smtp_port ||
        !config.smtp_user ||
        !config.smtp_password
      ) {
        throw new Error(
          `SMTP configuration incomplete for server '${config.name || serverName || "default"}'. Please check settings.`,
        );
      }


      // Create transporter
      const transporter = nodemailer.createTransport({
        host: config.smtp_host,
        port: config.smtp_port,
        secure: config.smtp_secure, // true for 465, false for other ports
        auth: {
          user: config.smtp_user,
          pass: config.smtp_password,
        },
        tls: {
          // do not fail on invalid certs if not secure
          rejectUnauthorized: config.smtp_secure,
        },
      });

      // Verify connection configuration
      await transporter.verify();

      // Prepare email data. Always provide an HTML alternative so that
      // paragraphs and line breaks are preserved in the recipient's client.
      const mailOptions = {
        from: emailOptions.from || `"${config.user}" <${config.user}>`, // Default to config user
        to: emailOptions.to,
        subject: emailOptions.subject,
        text: emailOptions.text,
        html: emailOptions.html || (emailOptions.text ? plainTextToHtml(emailOptions.text) : undefined),
        cc: emailOptions.cc,
        bcc: emailOptions.bcc,
        attachments: emailOptions.attachments,
      };
      const sentText = emailOptions.sentText || emailOptions.text;
      const sentMailOptions = {
        ...mailOptions,
        text: sentText,
        // The Sent copy may contain original + translation, so its HTML has to
        // be regenerated from the combined text instead of reusing the original.
        html: sentText && sentText !== emailOptions.text
          ? plainTextToHtml(sentText)
          : mailOptions.html,
      };
      // Send mail
      const info = await transporter.sendMail(mailOptions);

      console.log(`[Sender] ✉️ sent to ${emailOptions.to} — id: ${info.messageId}`);

      await this.appendAndSyncSentMail(config, mailOptions, sentMailOptions, info.messageId);

      return {
        success: true,
        messageId: info.messageId,
        message: "Email sent successfully",
      };
    } catch (error: any) {
      console.error("Error sending email:", error);
      return {
        success: false,
        message: `Error sending email: ${error.message}`,
      };
    }
  }
}
