
import express, { Request, Response } from "express";
import { asyncHandler } from "../utils/async-handler";
import { emailDownloaderController as emailDownloader } from "../container";

const router = express.Router();

/**
 * @swagger
 * /api/config/settings:
 *   get:
 *     summary: Get all configured servers
 *     tags: [Config]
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
router.get("/settings", asyncHandler((req: Request, res: Response) =>
  emailDownloader.getConfiguredServers(req, res)
));

/**
 * @swagger
 * /api/config/settings:
 *   post:
 *     summary: Save or update server configuration
 *     tags: [Config]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ServerConfig'
 *     responses:
 *       200:
 *         description: Configuration saved successfully
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiResponse'
 */
router.post("/settings", asyncHandler((req: Request, res: Response) =>
  emailDownloader.saveServerConfig(req, res)
));

/**
 * @swagger
 * /api/config/settings/{name}:
 *   delete:
 *     summary: Delete server configuration
 *     tags: [Config]
 *     parameters:
 *       - in: path
 *         name: name
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Configuration deleted successfully
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiResponse'
 */
router.delete("/settings/:name", asyncHandler((req: Request, res: Response) =>
  emailDownloader.deleteServerConfig(req, res)
));

export default router;
