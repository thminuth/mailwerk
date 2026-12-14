
import express, { Request, Response } from "express";
import fs from "fs";
import multer from "multer";
import rateLimit from "express-rate-limit";
import { asyncHandler } from "../utils/async-handler";
import { AppError, BadRequestError, NotFoundError } from "../utils/errors";
import { outboxService } from "../services/outbox.service";
import { contactService } from "../services/contact.service";

const router = express.Router();
const upload = multer({ dest: "uploads/" }); // Configure as needed

// Rate limit on dispatch endpoints (spam/abuse protection)
const sendLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Zu viele Sende-Anfragen. Bitte kurz warten." },
});

/**
 * @swagger
 * /api/email/send:
 *   post:
 *     summary: Send an email
 *     tags: [Email]
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             properties:
 *               server:
 *                 type: string
 *               to:
 *                 type: string
 *               subject:
 *                 type: string
 *               text:
 *                 type: string
 *               html:
 *                 type: string
 *               cc:
 *                 type: string
 *               bcc:
 *                 type: string
 *               from:
 *                 type: string
 *               attachments:
 *                 type: array
 *                 items:
 *                   type: string
 *                   format: binary
 *     responses:
 *       200:
 *         description: Email sent successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 messageId:
 *                   type: string
 *                 message:
 *                   type: string
 *       500:
 *         description: Error sending email
 */
router.post("/send", sendLimiter, upload.array("attachments"), asyncHandler(async (req: Request, res: Response) => {
  const { server, to, subject, text, html, cc, bcc, from, originalText, translationLanguage } = req.body;

  if (!to || typeof to !== "string" || !to.trim()) {
    throw new BadRequestError("Recipient ('to') is required");
  }

  const files = req.files as Express.Multer.File[] | undefined;
  try {
    const original = typeof originalText === "string" ? originalText.trim() : "";
    const translated = typeof text === "string" ? text.trim() : "";
    let sentContent: string | undefined;
    if (original && translated && original !== translated) {
      const lang = typeof translationLanguage === "string" && translationLanguage.trim()
        ? translationLanguage.trim()
        : "";
      const header = lang ? `Übersetzung (${lang})` : "Übersetzung";
      sentContent = `${original}\n\n────────────────────────\n${header}\n\n${translated}`;
    }

    // Enqueue the mail — the outbox worker performs the actual SMTP dispatch
    const outboxId = await outboxService.enqueue(
      {
        serverName: server,
        from,
        to,
        subject,
        content: text,
        htmlContent: html,
        cc,
        bcc,
        originalContent: original || undefined,
        translationLanguage: typeof translationLanguage === "string" ? translationLanguage : undefined,
        sentContent,
      },
      (files || []).map((file) => ({
        filename: file.originalname,
        path: file.path,
        contentType: file.mimetype,
      })),
    );

    // Capture sent recipients into contact list (fire-and-forget)
    contactService
      .captureFromEmail({
        to,
        cc,
        bcc,
        source: "sent",
      })
      .catch(() => {});

    res.json({
      success: true,
      queued: true,
      outboxId,
      message: "E-Mail wurde zum Senden eingereiht und wird im Hintergrund versendet.",
    });
  } catch (err) {
    // Clean up temp files when enqueueing failed
    (files || []).forEach((file) => fs.unlink(file.path, () => {}));
    throw new AppError(`E-Mail konnte nicht eingereiht werden: ${(err as Error).message}`, 500);
  }
}));

/**
 * @swagger
 * /api/email/outbox:
 *   get:
 *     summary: List outbox jobs (queue status of dispatched emails)
 *     tags: [Email]
 *     parameters:
 *       - in: query
 *         name: status
 *         required: false
 *         schema:
 *           type: string
 *           enum: [pending, sending, sent, failed]
 *     responses:
 *       200:
 *         description: List of outbox jobs
 */
router.get("/outbox", asyncHandler(async (req: Request, res: Response) => {
  const status = req.query.status as string | undefined;
  const jobs = await outboxService.list(status);
  res.json({ success: true, count: jobs.length, jobs });
}));

/**
 * @swagger
 * /api/email/outbox/{id}:
 *   delete:
 *     summary: Cancel/remove a queued or failed outbox job
 *     tags: [Email]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Job removed
 *       404:
 *         description: Job not found or already sent
 */
router.delete("/outbox/:id", asyncHandler(async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!id || isNaN(id)) {
    throw new BadRequestError("Valid Outbox ID is required");
  }
  const removed = await outboxService.cancel(id);
  if (!removed) {
    throw new NotFoundError("Cancellable outbox job");
  }
  res.json({ success: true, message: "Outbox-Eintrag entfernt." });
}));

export default router;
