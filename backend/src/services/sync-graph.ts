import { StateGraph, StateSchema, START, END, Send, ReducedValue } from '@langchain/langgraph';
import { z } from 'zod';
import { EmailStorage } from '../controllers/email-storage';
import { EmailImap } from '../controllers/email-imap';
import { emailAnalysisQueueManager } from './email-analysis-queue';

// ────────────────────────────────────────────────────────────────────────────
// State Schema
// ────────────────────────────────────────────────────────────────────────────

export interface SyncResult {
  serverName: string;
  success: boolean;
  newEmails: number;
  message: string;
}

const SyncState = new StateSchema({
  // List of all server configs to process in this run
  servers: z.array(z.object({
    name: z.string(),
    host: z.string(),
    port: z.number(),
    user: z.string(),
    password: z.string(),
    secure: z.boolean(),
    mailboxes: z.array(z.string()).optional(),
  })).default(() => []),

  // Accumulated results (one entry per server)
  results: new ReducedValue(
    z.array(z.object({
      serverName: z.string(),
      success: z.boolean(),
      newEmails: z.number(),
      message: z.string(),
    })).default(() => []),
    { reducer: (curr: SyncResult[], upd: SyncResult[]) => curr.concat(upd) }
  ),

  // Total run stats
  runStartedAt: z.string().default(''),
});

type SyncStateType = typeof SyncState.State;
type ServerConfig = SyncStateType['servers'][number];

// ────────────────────────────────────────────────────────────────────────────
// Services (instantiated once, shared across runs)
// ────────────────────────────────────────────────────────────────────────────

const emailStorage = new EmailStorage();
const emailImap = new EmailImap();

// ────────────────────────────────────────────────────────────────────────────
// Node 1: loadServers
// Reads all configured servers from the master DB and fans out via Send.
// ────────────────────────────────────────────────────────────────────────────

async function loadServers(_state: SyncStateType) {
  const now = new Date().toISOString();

  const servers = await emailStorage.getAllServerConfigs();

  if (!servers || servers.length === 0) {
    console.warn('[SyncGraph] No configured servers found. Skipping sync.');
    return { servers: [], results: [], runStartedAt: now };
  }


  return {
    servers: servers.map((s) => ({
      name: s.name,
      host: s.host,
      port: s.port,
      user: s.user,
      password: s.password,
      secure: Boolean(s.secure),
      mailboxes: Array.isArray(s.mailboxes) ? s.mailboxes : [],
    })),
    runStartedAt: now,
  };
}

// ────────────────────────────────────────────────────────────────────────────
// Fan-out router: dispatch one Send per server to downloadServer
// ────────────────────────────────────────────────────────────────────────────

function fanOutToServers(state: SyncStateType): Send[] {
  if (state.servers.length === 0) {
    return [new Send('summarize', {})];
  }
  return state.servers.map(
    (server) => new Send('downloadServer', { server })
  );
}

// ────────────────────────────────────────────────────────────────────────────
// Node 2: downloadServer (per-server worker node)
// Downloads all mailboxes for one server, then triggers analysis queue.
// ────────────────────────────────────────────────────────────────────────────

async function downloadServer(state: { server: ServerConfig }) {
  const { server } = state;
  try {
    const mailboxes: string[] = (server.mailboxes && server.mailboxes.length > 0)
      ? server.mailboxes
      : [];

    if (mailboxes.length === 0) {
      console.warn(`[SyncGraph] No mailboxes for "${server.name}" – skipping.`);
      return {
        results: [{
          serverName: server.name,
          success: false,
          newEmails: 0,
          message: 'No mailboxes configured in master.db.',
        }],
      };
    }


    // Load already-known message IDs PER MAILBOX so emails present in multiple
    // folders (e.g. self-sent emails in both INBOX and Sent) are kept per folder.
    const existingRows = await emailStorage.getMessageIdsWithMailbox(server.name);
    const existingByMailbox = new Map<string, Set<string>>();
    for (const row of existingRows) {
      const key = String(row.mailbox || '').toUpperCase();
      if (!existingByMailbox.has(key)) {
        existingByMailbox.set(key, new Set<string>());
      }
      if (row.message_id) {
        existingByMailbox.get(key)!.add(row.message_id);
      }
    }

    // Download each mailbox — track server message IDs per mailbox.
    // A failed mailbox reports unknown server state and must NOT feed
    // deletion detection (otherwise local mails get wiped and re-downloaded
    // as "new" next cycle, losing ai_analyzed flags → full KI re-analysis).
    let totalDownloaded = 0;
    const serverIdsByMailbox = new Map<string, Set<string>>();
    const failedMailboxes = new Set<string>();

    for (const mailbox of mailboxes) {
      const mbKey = mailbox.toUpperCase();
      const mailboxProcessedIds = existingByMailbox.get(mbKey) ?? new Set<string>();
      existingByMailbox.set(mbKey, mailboxProcessedIds);
      try {
        const result = await emailImap.fetchEmailsFromMailbox(mailbox, server, mailboxProcessedIds);
        if (!result.success) {
          failedMailboxes.add(mailbox);
          console.error(`[SyncGraph] Mailbox "${mailbox}" for ${server.name} reported failure — skipping deletion detection for it:`, result.message);
          continue;
        }
        totalDownloaded += result.downloadedCount;
        serverIdsByMailbox.set(mbKey, new Set(result.serverMessageIds));
      } catch (err: unknown) {
        failedMailboxes.add(mailbox);
        const errMsg = err instanceof Error ? err.message : String(err);
        console.error(`[SyncGraph] Error downloading mailbox "${mailbox}" for ${server.name}:`, errMsg);
      }
    }

    // Post-sync: delete only DB rows that no longer exist in THEIR OWN mailbox
    // on the IMAP server (preserves multi-folder copies like INBOX + Sent).
    let deletedCount = 0;
    try {
      const dbEmails = await emailStorage.getMessageIdsWithMailbox(server.name);
      const failedUpper = new Set([...failedMailboxes].map((m) => m.toUpperCase()));

      const deletedRowIds = dbEmails
        .filter((e) => {
          const mbKey = String(e.mailbox || '').toUpperCase();
          if (failedUpper.has(mbKey)) return false;
          const serverIds = serverIdsByMailbox.get(mbKey);
          if (!serverIds) return false;
          return !serverIds.has(e.message_id);
        })
        .map((e) => e.id);

      if (deletedRowIds.length > 0) {
        deletedCount = await emailStorage.deleteEmailsByIds(server.name, deletedRowIds);
      }
    } catch (syncErr) {
      console.error(`[SyncGraph] Post-sync error for ${server.name}:`, syncErr);
    }

    // Kick off async AI analysis + translation for this server (never blocks
    // the sync). Only mails that are due & auto-eligible are enqueued.
    emailAnalysisQueueManager.getQueue(server.name).enqueueDueJobs().catch((err: unknown) => {
      console.error(`[SyncGraph] Analysis kick-off error for ${server.name}:`, err);
    });

    return {
      results: [{
        serverName: server.name,
        success: true,
        newEmails: totalDownloaded,
        message: `Downloaded ${totalDownloaded} new emails.`,
      }],
    };

  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    console.error(`[SyncGraph] ❌ Failed sync for server ${server.name}:`, errMsg);
    return {
      results: [{
        serverName: server.name,
        success: false,
        newEmails: 0,
        message: errMsg,
      }],
    };
  }
}

// ────────────────────────────────────────────────────────────────────────────
// Node 3: summarize — logs the download result and kicks the async analysis
// queues. It does NOT wait for the LLM: analysis + retries run independently
// in the per-server queues and report via the 'new-emails' socket event once
// the content is complete.
// ────────────────────────────────────────────────────────────────────────────

async function summarize(state: SyncStateType) {
  const { results = [], runStartedAt } = state;
  const safeResults = Array.isArray(results) ? results : [];
  const serverNames = safeResults.map(r => r.serverName);

  // Safety net: make sure every server's queue is kicked (idempotent, deduped).
  for (const name of serverNames) {
    emailAnalysisQueueManager.getQueue(name).enqueueDueJobs().catch((err: unknown) => {
      console.error(`[SyncGraph] Analysis kick-off error for ${name}:`, err);
    });
  }

  const duration = runStartedAt
    ? `${((Date.now() - new Date(runStartedAt).getTime()) / 1000).toFixed(1)}s`
    : '?';

  const total = safeResults.reduce((sum, r) => sum + r.newEmails, 0);
  const failed = safeResults.filter((r) => !r.success);

  const failedInfo = failed.length > 0 ? ` | Failed: ${failed.map(f => f.serverName).join(', ')}` : '';
  console.log(`[Sync] ✅ Download complete in ${duration} — ${safeResults.length} server(s), ${total} new email(s)${failedInfo} (AI analysis continues asynchronously)`);

  return {};
}

// ────────────────────────────────────────────────────────────────────────────
// Build & compile the graph
// ────────────────────────────────────────────────────────────────────────────

const syncGraph = new StateGraph(SyncState)
  .addNode('loadServers', loadServers)
  .addNode('downloadServer', downloadServer)
  .addNode('summarize', summarize)
  .addEdge(START, 'loadServers')
  .addConditionalEdges('loadServers', fanOutToServers, ['downloadServer', 'summarize'])
  .addEdge('downloadServer', 'summarize')
  .addEdge('summarize', END)
  .compile();

// ────────────────────────────────────────────────────────────────────────────
// Public API
// ────────────────────────────────────────────────────────────────────────────

/**
 * Runs one full sync cycle: download all servers → trigger AI analysis.
 * Safe to call multiple times (concurrent calls are logged but not blocked).
 */
let isSyncRunning = false;
let lastRunAt: string | null = null;
let lastCompleteAt: string | null = null;

export function isSyncCurrentlyRunning(): boolean {
  return isSyncRunning;
}

export function getSyncTimestamps(): { lastRunAt: string | null; lastCompleteAt: string | null } {
  return { lastRunAt, lastCompleteAt };
}

export async function runSync(): Promise<void> {
  if (isSyncRunning || isSyncLocked()) {
    console.log('[SyncGraph] ⚠ Sync already running, skipping this interval.');
    return;
  }
  isSyncRunning = true;
  lastRunAt = new Date().toISOString();
  await acquireSyncLock('scheduler');
  try {
    await syncGraph.invoke({});
    lastCompleteAt = new Date().toISOString();
  } catch (err) {
    console.error('[SyncGraph] Unexpected error during sync run:', err);
  } finally {
    releaseSyncLock('scheduler');
    isSyncRunning = false;
  }
}

// ────────────────────────────────────────────────────────────────────────────
// Cross-task sync mutex — serializes ALL download+reconcile writers
// (scheduler runSync vs. config-save background performDownloadAll).
// Without it, two overlapping runs compute deletion detection from
// different server views: run A wipes rows run B just inserted →
// re-download as "new" next cycle with ai_analyzed lost (KI re-analysis).
// ────────────────────────────────────────────────────────────────────────────

let syncLockHolder: string | null = null;
let syncLockWaiters: Array<() => void> = [];

export function isSyncLocked(): boolean {
  return syncLockHolder !== null;
}

async function acquireSyncLock(owner: string): Promise<void> {
  while (syncLockHolder !== null) {
    await new Promise<void>((resolve) => syncLockWaiters.push(resolve));
  }
  syncLockHolder = owner;
}

function releaseSyncLock(owner: string): void {
  if (syncLockHolder !== owner) return;
  syncLockHolder = null;
  const wake = syncLockWaiters.splice(0);
  for (const resolve of wake) resolve();
}

/**
 * Runs fn holding the global sync lock (waits for the current holder).
 * Use for every download+reconcile task outside the scheduler.
 */
export async function runWithSyncLock<T>(owner: string, fn: () => Promise<T>): Promise<T> {
  await acquireSyncLock(owner);
  try {
    return await fn();
  } finally {
    releaseSyncLock(owner);
  }
}

/**
 * Starts the automatic sync scheduler.
 * Runs immediately on startup, then every `intervalMinutes` minutes.
 */
export function startSyncScheduler(intervalMinutes = 10): void {
  console.log(`[Sync] Scheduler started — interval: ${intervalMinutes}min.`);

  runSync();

  const intervalMs = intervalMinutes * 60 * 1000;
  setInterval(() => runSync(), intervalMs);
}
