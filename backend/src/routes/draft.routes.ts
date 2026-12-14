import express, { Request, Response } from "express";
import { asyncHandler } from "../utils/async-handler";
import { draftController as drafts } from "../container";

const router = express.Router();

/**
 * @swagger
 * /api/client/{server}/drafts:
 *   get:
 *     summary: List all locally stored drafts for a server
 *     tags: [Drafts]
 *     parameters:
 *       - in: path
 *         name: server
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: List of drafts
 */
router.get("/:server/drafts", asyncHandler((req: Request, res: Response) =>
  drafts.listDrafts(req, res)
));

/**
 * @swagger
 * /api/client/{server}/drafts/{draftId}:
 *   get:
 *     summary: Get a single draft by ID
 *     tags: [Drafts]
 *     parameters:
 *       - in: path
 *         name: server
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: draftId
 *         required: true
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: The draft
 */
router.get("/:server/drafts/:draftId", asyncHandler((req: Request, res: Response) =>
  drafts.getDraft(req, res)
));

/**
 * @swagger
 * /api/client/{server}/drafts:
 *   post:
 *     summary: Create a new draft
 *     tags: [Drafts]
 *     parameters:
 *       - in: path
 *         name: server
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               to:
 *                 type: string
 *               cc:
 *                 type: string
 *               bcc:
 *                 type: string
 *               subject:
 *                 type: string
 *               content:
 *                 type: string
 *               htmlContent:
 *                 type: string
 *     responses:
 *       200:
 *         description: Draft created, returns the new draftId
 */
router.post("/:server/drafts", asyncHandler((req: Request, res: Response) =>
  drafts.createDraft(req, res)
));

/**
 * @swagger
 * /api/client/{server}/drafts/{draftId}:
 *   put:
 *     summary: Update an existing draft
 *     tags: [Drafts]
 *     parameters:
 *       - in: path
 *         name: server
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: draftId
 *         required: true
 *         schema:
 *           type: integer
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               to:
 *                 type: string
 *               cc:
 *                 type: string
 *               bcc:
 *                 type: string
 *               subject:
 *                 type: string
 *               content:
 *                 type: string
 *               htmlContent:
 *                 type: string
 *     responses:
 *       200:
 *         description: Draft updated
 */
router.put("/:server/drafts/:draftId", asyncHandler((req: Request, res: Response) =>
  drafts.updateDraft(req, res)
));

/**
 * @swagger
 * /api/client/{server}/drafts/{draftId}:
 *   delete:
 *     summary: Delete a draft
 *     tags: [Drafts]
 *     parameters:
 *       - in: path
 *         name: server
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: draftId
 *         required: true
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Draft deleted
 */
router.delete("/:server/drafts/:draftId", asyncHandler((req: Request, res: Response) =>
  drafts.deleteDraft(req, res)
));

export default router;