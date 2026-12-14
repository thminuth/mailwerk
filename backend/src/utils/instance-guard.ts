/**
 * Single-instance guard.
 *
 * Ensures only ONE backend process runs against a data directory at a time.
 * Two instances would open the same SQLite files concurrently (SQLITE_BUSY)
 * and both would run the sync/analysis schedulers.
 *
 * Mechanism: an exclusive lock file in the data directory
 * (data/.backend-instance.lock) containing PID, hostname, start time and a
 * heartbeat. On startup a live owner is detected via PID liveness, zombie
 * state (ps stat = Z) and process start-time comparison (PID reuse). Stale
 * locks (dead/zombie owner, reused PID) are taken over automatically.
 *
 * Escape hatch: ALLOW_MULTIPLE_INSTANCES=1 disables the guard.
 */
import fs from "fs";
import os from "os";
import path from "path";
import { execFileSync } from "child_process";

export interface InstanceGuardOptions {
  /** Directory that contains the lock file (default: <cwd>/data). */
  dataDir?: string;
  /** How long to wait for a previous instance to shut down (nodemon restarts). */
  waitMs?: number;
  /** Heartbeat age after which a lock from another host is considered stale. */
  staleAfterMs?: number;
  /** Heartbeat update interval. */
  heartbeatMs?: number;
  /** Lock file name. */
  lockName?: string;
}

interface LockInfo {
  pid: number;
  host: string;
  startedAt: string;
  heartbeatAt: string;
  /** `ps -o lstart=` of the owning process — detects PID reuse. */
  processStartedAt?: string;
}

const DEFAULT_WAIT_MS = 5_000;
const DEFAULT_STALE_AFTER_MS = 45_000;
const DEFAULT_HEARTBEAT_MS = 15_000;
const RETRY_STEP_MS = 250;

let held = false;
let lockFilePath: string | null = null;
let heartbeatTimer: NodeJS.Timeout | null = null;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function readLock(file: string): LockInfo | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed && typeof parsed.pid === "number") {
      return parsed as LockInfo;
    }
  } catch {
    /* missing or partially written */
  }
  return null;
}

/** True when the PID exists (EPERM means it exists but belongs to another user). */
function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

function psValue(pid: number, format: string): string | null {
  try {
    const out = execFileSync("ps", ["-p", String(pid), "-o", `${format}=`], {
      encoding: "utf8",
      timeout: 2000,
      env: { ...process.env, LC_ALL: "C" },
    }).trim();
    return out || null;
  } catch {
    return null;
  }
}

/** A defunct (zombie) process holds no resources and must not block startup. */
function isZombie(pid: number): boolean {
  const stat = psValue(pid, "stat");
  return !!stat && stat.toUpperCase().startsWith("Z");
}

function processStartTime(pid: number): string | null {
  return psValue(pid, "lstart");
}

type OwnerStatus = { alive: boolean; reason: string };

function lockOwnerStatus(info: LockInfo | null, file: string, staleAfterMs: number): OwnerStatus {
  if (!info) {
    // Unreadable/partial lock file: only treat as live while it is brand new
    // (another instance may be writing it right now).
    try {
      const age = Date.now() - fs.statSync(file).mtimeMs;
      return age <= 5_000
        ? { alive: true, reason: "lock file is being created" }
        : { alive: false, reason: `stale/unreadable lock file (${Math.round(age / 1000)}s old)` };
    } catch {
      return { alive: false, reason: "no lock file" };
    }
  }

  if (info.host !== os.hostname()) {
    const age = Date.now() - new Date(info.heartbeatAt).getTime();
    return {
      alive: age <= staleAfterMs,
      reason: `remote owner ${info.host} (PID ${info.pid}), heartbeat ${Math.round(age / 1000)}s old`,
    };
  }

  if (!pidAlive(info.pid)) {
    return { alive: false, reason: `PID ${info.pid} is not running` };
  }
  if (isZombie(info.pid)) {
    return { alive: false, reason: `PID ${info.pid} is a zombie` };
  }
  if (info.processStartedAt) {
    const currentStart = processStartTime(info.pid);
    if (currentStart && currentStart !== info.processStartedAt) {
      return { alive: false, reason: `PID ${info.pid} was reused by another process` };
    }
  }
  return { alive: true, reason: `PID ${info.pid} is running (started ${info.startedAt})` };
}

function startHeartbeat(intervalMs: number): void {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = setInterval(() => {
    if (!held || !lockFilePath) return;
    try {
      const info = readLock(lockFilePath);
      // Lock was removed or taken over → stop claiming it.
      if (!info || info.pid !== process.pid) {
        held = false;
        if (heartbeatTimer) clearInterval(heartbeatTimer);
        heartbeatTimer = null;
        return;
      }
      info.heartbeatAt = new Date().toISOString();
      fs.writeFileSync(lockFilePath, JSON.stringify(info, null, 2));
    } catch {
      /* ignore transient write errors */
    }
  }, intervalMs);
  heartbeatTimer.unref?.();
}

function releaseLock(): void {
  if (!held || !lockFilePath) return;
  held = false;
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  try {
    const info = readLock(lockFilePath);
    if (info?.pid === process.pid) {
      fs.unlinkSync(lockFilePath);
    }
  } catch {
    /* already gone */
  }
}

function registerCleanup(): void {
  process.once("exit", releaseLock);
  // SIGINT/SIGTERM: graceful shutdown. SIGUSR2: nodemon restart signal.
  for (const signal of ["SIGINT", "SIGTERM", "SIGUSR2"] as const) {
    process.once(signal, () => {
      releaseLock();
      process.exit(0);
    });
  }
}

/**
 * Acquires the single-instance lock or throws when another live backend owns it.
 * Waits up to `waitMs` so a restarting (nodemon) predecessor can exit cleanly.
 */
export async function acquireInstanceLock(options: InstanceGuardOptions = {}): Promise<void> {
  if (held) return;

  if (process.env.ALLOW_MULTIPLE_INSTANCES === "1") {
    console.warn("[Instance] Single-instance guard DISABLED via ALLOW_MULTIPLE_INSTANCES=1");
    return;
  }

  const dataDir = options.dataDir ?? path.join(process.cwd(), "data");
  const lockName = options.lockName ?? ".backend-instance.lock";
  const waitMs = options.waitMs ?? DEFAULT_WAIT_MS;
  const staleAfterMs = options.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const file = path.join(dataDir, lockName);

  fs.mkdirSync(dataDir, { recursive: true });
  lockFilePath = file;

  const deadline = Date.now() + waitMs;
  let lastReason = "unknown";

  while (true) {
    const info = readLock(file);

    // Already ours (e.g. guard called twice in the same process).
    if (info && info.pid === process.pid && info.host === os.hostname()) {
      held = true;
      startHeartbeat(heartbeatMs);
      registerCleanup();
      return;
    }

    const owner = lockOwnerStatus(info, file, staleAfterMs);
    lastReason = owner.reason;

    if (!owner.alive) {
      // Take over: remove the stale file, then create exclusively. If another
      // process wins the race, openSync('wx') fails with EEXIST and we re-check.
      try {
        fs.unlinkSync(file);
      } catch {
        /* vanished between check and unlink */
      }
      try {
        const fd = fs.openSync(file, "wx");
        const payload: LockInfo = {
          pid: process.pid,
          host: os.hostname(),
          startedAt: new Date().toISOString(),
          heartbeatAt: new Date().toISOString(),
          processStartedAt: processStartTime(process.pid) ?? undefined,
        };
        fs.writeSync(fd, JSON.stringify(payload, null, 2));
        fs.closeSync(fd);
        held = true;
        startHeartbeat(heartbeatMs);
        registerCleanup();
        console.log(`[Instance] Single-instance lock acquired (${file}, PID ${process.pid}).`);
        return;
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") {
          throw err;
        }
        // Another instance won the race — fall through to the wait loop.
      }
    }

    if (Date.now() >= deadline) {
      throw new Error(
        `Another backend instance is already running: ${lastReason}. ` +
        `Lock file: ${file}. Stop that process first ` +
        `(e.g. kill <PID>) or set ALLOW_MULTIPLE_INSTANCES=1 to override.`
      );
    }
    await sleep(RETRY_STEP_MS);
  }
}
