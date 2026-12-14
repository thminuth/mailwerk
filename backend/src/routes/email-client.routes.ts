
import express, { Request, Response } from "express";
import { asyncHandler } from "../utils/async-handler";
import { emailDownloaderController as emailDownloader } from "../container";
import { emailAiController as emailAi } from "../container";

const router = express.Router();

/**
 * @swagger
 * components:
 *   schemas:
 *     ServerConfig:
 *       type: object
 *       properties:
 *         id:
 *           type: integer
 *         name:
 *           type: string
 *         host:
 *           type: string
 *         port:
 *           type: integer
 *         user:
 *           type: string
 *         password:
 *           type: string
 *         pass:
 *           type: string
 *           description: Alias for password
 *         secure:
 *           type: boolean
 *         is_default:
 *           type: boolean
 *         smtp_host:
 *           type: string
 *         smtp_port:
 *           type: integer
 *         smtp_user:
 *           type: string
 *         smtp_password:
 *           type: string
 *         smtp_secure:
 *           type: boolean
 *         mailboxes:
 *           type: array
 *           items:
 *             type: string
 *     Email:
 *       type: object
 *       properties:
 *         id:
 *           type: integer
 *         uid:
 *           type: integer
 *         message_id:
 *           type: string
 *         from_address:
 *           type: string
 *         from_name:
 *           type: string
 *         to_address:
 *           type: string
 *         cc_address:
 *           type: string
 *         bcc_address:
 *           type: string
 *         subject:
 *           type: string
 *         received_date:
 *           type: string
 *           format: date-time
 *         content:
 *           type: string
 *         html_content:
 *           type: string
 *         file_path:
 *           type: string
 *         mailbox:
 *           type: string
 *         mailserver:
 *           type: string
 *         has_text_content:
 *           type: integer
 *         has_html_content:
 *           type: integer
 *         has_attachments:
 *           type: integer
 *         is_read:
 *           type: integer
 *         is_flagged:
 *           type: integer
 *         ai_language_code:
 *           type: string
 *         ai_language_name:
 *           type: string
 *         ai_categories:
 *           type: string
 *           description: JSON string array of categories
 *         ai_intention:
 *           type: string
 *         ai_summary:
 *           type: string
 *         ai_analyzed:
 *           type: integer
 *         translated_content:
 *           type: string
 *         translated_html_content:
 *           type: string
 *         ai_translated:
 *           type: integer
 *         attachment_count:
 *           type: integer
 *     Attachment:
 *       type: object
 *       properties:
 *         id:
 *           type: integer
 *         email_id:
 *           type: integer
 *         file_name:
 *           type: string
 *         file_path:
 *           type: string
 *         mime_type:
 *           type: string
 *         size:
 *           type: integer
 *     ApiResponse:
 *       type: object
 *       properties:
 *         success:
 *           type: boolean
 *         message:
 *           type: string
 */

/**
 * @swagger
 * /api/client/servers:
 *   get:
 *     summary: Get all configured email servers
 *     tags: [Client]
 *     responses:
 *       200:
 *         description: List of configured servers
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 count:
 *                   type: integer
 *                 servers:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/ServerConfig'
 */
router.get("/servers", asyncHandler((req: Request, res: Response) =>
  emailDownloader.getConfiguredServers(req, res)
));

/**
 * @swagger
 * /api/client/{server}/mailboxes:
 *   get:
 *     summary: Get mailboxes for a specific server
 *     tags: [Client]
 *     parameters:
 *       - in: path
 *         name: server
 *         required: true
 *         schema:
 *           type: string
 *         description: The server name (e.g., gmail)
 *     responses:
 *       200:
 *         description: List of mailboxes
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 count:
 *                   type: integer
 *                 mailboxes:
 *                   type: array
 *                   items:
 *                     type: string
 */
router.get("/:server/mailboxes", asyncHandler((req: Request, res: Response) =>
  emailDownloader.getAvailableMailboxes(req, res)
));

/**
 * @swagger
 * /api/client/{server}/emails/mailbox/{mailbox}:
 *   get:
 *     summary: Get emails from a specific mailbox for a specific server
 *     tags: [Client]
 *     parameters:
 *       - in: path
 *         name: server
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: mailbox
 *         required: true
 *         schema:
 *           type: string
 *         description: The mailbox name (can include slashes)
 *     responses:
 *       200:
 *         description: List of emails
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 count:
 *                   type: integer
 *                 emails:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/Email'
 */
router.get("/:server/emails/mailbox/*mailbox", asyncHandler((req: Request, res: Response) =>
  emailDownloader.getEmailsByMailbox(req, res)
));

/**
 * @swagger
 * /api/client/{server}/emails/{emailId}/attachments:
 *   get:
 *     summary: Get attachments for a specific email
 *     tags: [Client]
 *     parameters:
 *       - in: path
 *         name: server
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: emailId
 *         required: true
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: List of attachments
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 attachments:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/Attachment'
 */
router.get("/:server/emails/:emailId/attachments", asyncHandler((req: Request, res: Response) =>
  emailDownloader.getAttachments(req, res)
));

/**
 * @swagger
 * /api/client/{server}/emails/{emailId}:
 *   delete:
 *     summary: Delete an email
 *     tags: [Client]
 *     parameters:
 *       - in: path
 *         name: server
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: emailId
 *         required: true
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Success message
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiResponse'
 */
router.delete("/:server/emails/:emailId", asyncHandler((req: Request, res: Response) =>
  emailDownloader.deleteEmail(req, res)
));

/**
 * @swagger
 * /api/client/{server}/attachments/{attachmentId}/download:
 *   get:
 *     summary: Download a specific attachment
 *     tags: [Client]
 *     parameters:
 *       - in: path
 *         name: server
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: attachmentId
 *         required: true
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: The attachment file
 *         content:
 *           application/octet-stream:
 *             schema:
 *               type: string
 *               format: binary
 */
router.get("/:server/attachments/:attachmentId/download", asyncHandler((req: Request, res: Response) =>
  emailDownloader.downloadAttachment(req, res)
));

/**
 * @swagger
 * /api/client/{server}/emails/{emailId}/smart-replies:
 *   get:
 *     summary: Generate 2–3 AI reply suggestions for an email
 *     tags: [Client]
 *     parameters:
 *       - in: path
 *         name: server
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: emailId
 *         required: true
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Reply suggestions
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 replies:
 *                   type: array
 *                   items:
 *                     type: string
 */
router.get("/:server/emails/:emailId/smart-replies", asyncHandler((req: Request, res: Response) =>
  emailAi.getSmartReplies(req, res)
));

/**
 * @swagger
 * /api/client/{server}/emails/{emailId}/translate:
 *   post:
 *     summary: Translate an email on demand (any mailbox) and store it next to the original
 *     tags: [Client]
 *     parameters:
 *       - in: path
 *         name: server
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: emailId
 *         required: true
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Translation result (may be a no-op for German emails)
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 translated:
 *                   type: boolean
 *                 sourceLanguage:
 *                   type: string
 *                 sourceLanguageName:
 *                   type: string
 *                 translatedContent:
 *                   type: string
 *                   nullable: true
 *                 translatedHtmlContent:
 *                   type: string
 *                   nullable: true
 *                 message:
 *                   type: string
 *       400:
 *         description: Invalid email ID/server or no translatable text
 *       404:
 *         description: Email not found
 */
router.post("/:server/emails/:emailId/translate", asyncHandler((req: Request, res: Response) =>
  emailAi.translateEmail(req, res)
));

/**
 * @swagger
 * /api/client/{server}/attachments/{attachmentId}/summary:
 *   get:
 *     summary: Get (or generate) the AI summary of an attachment (PDF/DOCX/TXT)
 *     tags: [Client]
 *     parameters:
 *       - in: path
 *         name: server
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: attachmentId
 *         required: true
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Attachment summary (cached or newly generated)
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 attachmentId:
 *                   type: integer
 *                 fileName:
 *                   type: string
 *                 summary:
 *                   type: string
 *                   nullable: true
 *                 fromCache:
 *                   type: boolean
 *                 unsupported:
 *                   type: boolean
 */
router.get("/:server/attachments/:attachmentId/summary", asyncHandler((req: Request, res: Response) =>
  emailAi.getAttachmentSummary(req, res)
));

/**
 * @swagger
 * /api/client/{server}/attachments/{attachmentId}/ocr:
 *   get:
 *     summary: Get the OCR text of a scanned attachment (generates it first if needed)
 *     tags: [Client]
 *     parameters:
 *       - in: path
 *         name: server
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: attachmentId
 *         required: true
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: OCR text with metadata
 *       404:
 *         description: No scan detected or OCR unavailable
 */
router.get("/:server/attachments/:attachmentId/ocr", asyncHandler((req: Request, res: Response) =>
  emailAi.getAttachmentOcr(req, res)
));

/**
 * @swagger
 * /api/client/{server}/attachments/{attachmentId}/ocr-pdf:
 *   get:
 *     summary: Download the searchable sandwich PDF of a scanned attachment
 *     tags: [Client]
 *     parameters:
 *       - in: path
 *         name: server
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: attachmentId
 *         required: true
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Searchable PDF file
 *       404:
 *         description: No sandwich PDF available
 */
router.get("/:server/attachments/:attachmentId/ocr-pdf", asyncHandler((req: Request, res: Response) =>
  emailAi.getAttachmentOcrPdf(req, res)
));

/**
 * @swagger
 * /api/client/{server}/emails/{emailId}/read:
 *   patch:
 *     summary: Mark an email as read or unread (local DB + IMAP \Seen)
 *     tags: [Client]
 *     parameters:
 *       - in: path
 *         name: server
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: emailId
 *         required: true
 *         schema:
 *           type: integer
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - isRead
 *             properties:
 *               isRead:
 *                 type: boolean
 *     responses:
 *       200:
 *         description: Read state updated
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiResponse'
 */
router.patch("/:server/emails/:emailId/read", asyncHandler((req: Request, res: Response) =>
  emailDownloader.markEmailRead(req, res)
));

/**
 * @swagger
 * /api/client/{server}/emails/{emailId}/flag:
 *   patch:
 *     summary: Flag or unflag an email (local DB + IMAP \Flagged)
 *     tags: [Client]
 *     parameters:
 *       - in: path
 *         name: server
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: emailId
 *         required: true
 *         schema:
 *           type: integer
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - isFlagged
 *             properties:
 *               isFlagged:
 *                 type: boolean
 *     responses:
 *       200:
 *         description: Flag state updated
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiResponse'
 */
router.patch("/:server/emails/:emailId/flag", asyncHandler((req: Request, res: Response) =>
  emailDownloader.markEmailFlagged(req, res)
));

/**
 * @swagger
 * /api/client/{server}/emails/{emailId}/move:
 *   post:
 *     summary: Move an email to another mailbox (IMAP move + local DB update)
 *     tags: [Client]
 *     parameters:
 *       - in: path
 *         name: server
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: emailId
 *         required: true
 *         schema:
 *           type: integer
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - targetMailbox
 *             properties:
 *               targetMailbox:
 *                 type: string
 *                 description: Full path of the target mailbox (can include slashes)
 *     responses:
 *       200:
 *         description: Email moved successfully
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiResponse'
 */
router.post("/:server/emails/:emailId/move", asyncHandler((req: Request, res: Response) =>
  emailDownloader.moveEmailToMailbox(req, res)
));

/**
 * @swagger
 * /api/client/{server}/emails/search:
 *   get:
 *     summary: Full-text search over subject, sender, recipients and content
 *     tags: [Client]
 *     parameters:
 *       - in: path
 *         name: server
 *         required: true
 *         schema:
 *           type: string
 *       - in: query
 *         name: q
 *         required: true
 *         schema:
 *           type: string
 *         description: The search term
 *       - in: query
 *         name: mailbox
 *         required: false
 *         schema:
 *           type: string
 *         description: Restrict search to this mailbox (including sub-mailboxes)
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *           default: 1
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 50
 *     responses:
 *       200:
 *         description: Search results
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 count:
 *                   type: integer
 *                 total:
 *                   type: integer
 *                 query:
 *                   type: string
 *                 emails:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/Email'
 */
router.get("/:server/emails/search", asyncHandler((req: Request, res: Response) =>
  emailDownloader.searchEmails(req, res)
));

export default router;

