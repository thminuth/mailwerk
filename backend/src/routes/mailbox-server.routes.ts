
import express, { Request, Response } from "express";
import { asyncHandler } from "../utils/async-handler";
import { emailDownloaderController as emailDownloader } from "../container";

const router = express.Router();

/**
 * @swagger
 * /api/download/check-setup:
 *   get:
 *     summary: Check environment and database setup
 *     tags: [Download]
 *     responses:
 *       200:
 *         description: Setup status
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiResponse'
 */
router.get("/check-setup", asyncHandler((req: Request, res: Response) =>
  emailDownloader.checkSetup(req, res)
));

/**
 * @swagger
 * /api/download/list-mailboxes:
 *   get:
 *     summary: List all mailboxes on the IMAP server
 *     tags: [Download]
 *     parameters:
 *       - in: query
 *         name: server
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: List of mailboxes from IMAP
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 mailboxes:
 *                   type: array
 *                   items:
 *                     type: string
 *                 message:
 *                   type: string
 */
router.get("/list-mailboxes", asyncHandler((req: Request, res: Response) => {
  // Fehler-Response darf nicht per ETag/304 gecacht werden (sonst sieht das
  // Frontend stale "Command failed" statt aktuellem Ergebnis)
  res.set("Cache-Control", "no-store");
  return emailDownloader.getMailboxesOnServer(req, res);
}));

/**
 * @swagger
 * /api/download/download-all:
 *   get:
 *     summary: DEPRECATED - server runs autonomously, use GET /api/sync/status
 *     tags: [Download]
 *     responses:
 *       410:
 *         description: Download trigger disabled (autonomous server mode)
 */
router.get("/download-all", asyncHandler(async (req: Request, res: Response) => {
  res.status(410).json({
    success: false,
    message: "Autonomous server mode: frontend download triggers are disabled. The scheduler syncs automatically. See GET /api/sync/status.",
  });
}));

/**
 * @swagger
 * /api/download/{mailbox}:
 *   get:
 *     summary: DEPRECATED - server runs autonomously, use GET /api/sync/status
 *     tags: [Download]
 *     responses:
 *       410:
 *         description: Download trigger disabled (autonomous server mode)
 */
router.get("/:mailbox", asyncHandler(async (req: Request, res: Response) => {
  res.status(410).json({
    success: false,
    message: "Autonomous server mode: frontend download triggers are disabled. The scheduler syncs automatically. See GET /api/sync/status.",
  });
}));

export default router;
