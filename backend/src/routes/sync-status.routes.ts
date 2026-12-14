import express, { Request, Response } from "express";
import { asyncHandler } from "../utils/async-handler";
import { isSyncCurrentlyRunning, getSyncTimestamps } from "../services/sync-graph";
import { emailAnalysisQueueManager } from "../services/email-analysis-queue";
import { EmailStorage } from "../controllers/email-storage";

const router = express.Router();
const emailStorage = new EmailStorage();

/**
 * @swagger
 * /api/sync/status:
 *   get:
 *     summary: Sync + AI analysis status (autonomous server mode)
 *     tags: [Sync]
 *     responses:
 *       200:
 *         description: Current sync status
 */
router.get(
  "/status",
  asyncHandler(async (_req: Request, res: Response) => {
    const { lastRunAt, lastCompleteAt } = getSyncTimestamps();
    const isSyncRunning = isSyncCurrentlyRunning();

    let servers: { name: string }[] = [];
    try {
      servers = await emailStorage.getAllServerConfigs();
    } catch {
      servers = [];
    }

    const perServer: Record<string, number> = {};
    const totalPerServer: Record<string, number> = {};
    const unreadPerServer: Record<string, number> = {};
    const mailboxesPerServer: Record<string, string[]> = {};
    let totalPending = 0;

    await Promise.all(
      servers.map(async (s) => {
        const name = s.name;
        // In-memory queue depth (waiting + in progress)
        const queued = emailAnalysisQueueManager.getQueue(name).getPendingCount();
        // DB truth: still unanalyzed INBOX mails
        let unanalyzed = 0;
        try {
          unanalyzed = (await emailStorage.getUnanalyzedEmails(name)).length;
        } catch {
          unanalyzed = 0;
        }
        const pending = Math.max(queued, unanalyzed);
        perServer[name] = pending;
        totalPending += pending;

        try {
          totalPerServer[name] = await emailStorage.getEmailCount(name);
        } catch {
          totalPerServer[name] = 0;
        }
        try {
          unreadPerServer[name] = await emailStorage.getUnreadInboxCount(name);
        } catch {
          unreadPerServer[name] = 0;
        }
        try {
          mailboxesPerServer[name] = (await emailStorage.getAvailableMailboxes(name)).mailboxes;
        } catch {
          mailboxesPerServer[name] = [];
        }
      })
    );

    // Queues for servers removed from config (defensive)
    for (const [name, count] of Object.entries(emailAnalysisQueueManager.getPendingCounts())) {
      if (!(name in perServer) && count > 0) {
        perServer[name] = count;
        totalPending += count;
      }
    }

    res.json({
      success: true,
      isSyncRunning,
      totalPending,
      perServer,
      totalPerServer,
      unreadPerServer,
      mailboxesPerServer,
      lastRunAt,
      lastCompleteAt,
      idle: !isSyncRunning && totalPending === 0,
    });
  })
);

export default router;
