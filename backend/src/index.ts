import cors from 'cors';
import dotenv from 'dotenv';
import express, { NextFunction, Request, Response } from 'express';
import path from 'path';
import emailClientRoutes from './routes/email-client.routes';
import draftRoutes from './routes/draft.routes';
import emailSenderRoutes from './routes/email-sender.routes';
import { outboxService } from './services/outbox.service';
import mailboxServerRoutes from './routes/mailbox-server.routes';
import serverConfigRoutes from './routes/server-config.routes';
import syncStatusRoutes from './routes/sync-status.routes';
import translateRoutes from './routes/translate.routes';
import contactRoutes from './routes/contact.routes';
import { contactService } from './services/contact.service';
import { preloadAllModels } from './services/ollama-manager/model-manager';
import { startSyncScheduler } from './services/sync-graph';
import { emailAnalysisQueueManager } from './services/email-analysis-queue';
import { socketService } from './services/socket.service';
import http from 'http';
import swaggerJsDoc from 'swagger-jsdoc';
import swaggerUi from 'swagger-ui-express';
import { AppError } from './utils/errors';
import { shouldStoreEmailFiles } from './utils/email-file-storage';
import { acquireInstanceLock } from './utils/instance-guard';
//import emailRoutes from "./routes/email.routes";

dotenv.config();

console.log(
	`[Storage] E-Mail-Dateiablage (JSON/HTML): ${shouldStoreEmailFiles() ? 'aktiv' : 'deaktiviert'}`
);

// ─────────────────────────────────────────────────────────────────────────────
// Global error guards — prevent ECONNRESET / IMAP disconnects from crashing
// ─────────────────────────────────────────────────────────────────────────────
process.on('unhandledRejection', (reason: unknown) => {
  const err = reason as Record<string, any> | null;
  const code = err?.code || err?.errno;
  if (code === 'ECONNRESET' || code === -4077) {
    console.warn('[Process] unhandledRejection – ECONNRESET (IMAP/TLS disconnect, ignored):', err?.message);
  } else {
    console.error('[Process] unhandledRejection:', reason);
  }
});

process.on('uncaughtException', (err: unknown) => {
  const error = err as Record<string, any> | null;
  const code = error?.code || error?.errno;
  if (code === 'ECONNRESET' || code === -4077) {
    console.warn('[Process] uncaughtException – ECONNRESET (IMAP/TLS disconnect, ignored):', error?.message);
  } else {
    console.error('[Process] uncaughtException – server continues:', err);
  }
});


async function main(): Promise<void> {
	// Single-instance guard: refuse to start while another backend is still
	// running against this data directory (e.g. a zombie/orphan from a
	// previous run). A short wait allows nodemon-style restarts to settle.
	try {
		await acquireInstanceLock();
	} catch (error) {
		console.error('[Instance] ❌', (error as Error)?.message || error);
		process.exit(1);
	}

	try {
	// Import the email routes (make sure email.routes.ts uses ES module export)

	const app = express();

	// Middleware
	app.use(cors());
	app.use(express.json());

	// Serve temporary files for OCR processing
	const tempDir = path.join(process.cwd(), 'data', 'temp');
	app.use('/temp', express.static(tempDir));

	// Routes
	//app.use("/api/emails", emailRoutes);
	// Mount client routes first to ensure specific paths (like /mailboxes) are matched before wildcards
	app.use('/api/client', draftRoutes);
	app.use('/api/client', emailClientRoutes);
	app.use('/api/download', mailboxServerRoutes);
	app.use('/api/config', serverConfigRoutes);
	app.use('/api/email', emailSenderRoutes);
	app.use('/api/sync', syncStatusRoutes);
	app.use('/api/translate', translateRoutes);
	app.use('/api/contacts', contactRoutes);

	// Swagger Documentation Setup
	const swaggerOptions = {
		definition: {
			openapi: '3.0.0',
			info: {
				title: 'Mail Explorer API',
				version: '1.0.0',
				description: 'API for downloading, parsing, storing, and analyzing emails.',
			},
			servers: [
				{
					url: 'http://localhost:3000',
					description: 'Local development server',
				},
			],
		},
		apis: ['./src/routes/*.ts'], // Path to the API docs
	};

	const swaggerDocs = swaggerJsDoc(swaggerOptions);
	app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerDocs));

	// Basic route
	app.get('/', (req: Request, res: Response) => {
		res.json({ message: 'Welcome to the Email Reader API' });
	});

	// Health check endpoint (restricted to local LAN)
	app.get('/health', (req: Request, res: Response) => {
		const ip = req.ip || req.socket.remoteAddress || '';
		const isLocal = ip === '127.0.0.1' || ip === '::1' || ip.includes('127.0.0.1') || ip.includes('192.168.') || ip.includes('10.') || !!ip.match(/172\.(1[6-9]|2[0-9]|3[0-1])\./);
		if (!isLocal) {
			return res.status(403).json({ error: 'Forbidden. Local LAN only.' });
		}
		res.json({ status: 'ok', uptime: process.uptime(), timestamp: new Date().toISOString() });
	});

	// Error handling middleware
	app.use((err: Error, req: Request, res: Response, next: NextFunction) => {
		console.error('Error:', err);
		const statusCode = err instanceof AppError ? err.statusCode : 500;
		res.status(statusCode).json({
			success: false,
			message: err.message || 'Something went wrong!',
		});
	});

	// Create HTTP server
	const server = http.createServer(app);

	// Initialize Socket.io
	socketService.init(server);

	// Start server
	const PORT = process.env.PORT ? Number(process.env.PORT) : 3000;
	server.listen(PORT, async () => {
		console.log(`Server is running on port ${PORT}`);

		// 1. Preload all LLM models into GPU at startup
		try {
			await preloadAllModels();
		} catch (error) {
			console.warn('Model preloading failed. Continuing startup without preload:', error);
		}

		// 2. Start automatic email sync & AI analysis scheduler
		const syncInterval = process.env.SYNC_INTERVAL_MINUTES ? Number(process.env.SYNC_INTERVAL_MINUTES) : 10;
		startSyncScheduler(syncInterval);

		// 2b. Start the async AI analysis recovery ticker (due retries, restart-safe)
		emailAnalysisQueueManager.startRecoveryTicker(60_000);

		// 3. Start the outbox worker (async SMTP dispatch with retries)
		outboxService.start();

		// 4. One-time contact backfill from existing server DBs (skipped if already done)
		contactService.backfillFromExistingDatabases().catch((err) => {
			console.warn('[Contacts] Initial backfill failed:', err);
		});
	});
	} catch (error) {
		console.error('Failed to start server:', error);
		process.exit(1);
	}
}

main().catch((error) => {
	console.error('Fatal startup error:', error);
	process.exit(1);
});
