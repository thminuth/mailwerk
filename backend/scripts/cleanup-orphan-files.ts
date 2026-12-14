/**
 * Orphan-file cleanup: reconciles `data/<server>/{emails,attachments,html}`
 * against the file_path references in `data/server_<server>.db`.
 *
 * - Files on disk that no DB row references  → orphans (deleted with --apply)
 * - DB rows whose file is missing on disk    → reported only, never deleted
 *
 * Usage (run from backend/):
 *   npx ts-node scripts/cleanup-orphan-files.ts           # dry-run (default)
 *   npx ts-node scripts/cleanup-orphan-files.ts --apply   # actually delete
 */
import fs from "fs";
import path from "path";
import sqlite3 from "sqlite3";

const DATA_DIR = path.join(process.cwd(), "data");
const MANAGED_SUBDIRS = ["emails", "attachments", "html"];
const APPLY = process.argv.includes("--apply");

function allAsync(db: sqlite3.Database, sql: string, params: any[] = []): Promise<any[]> {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err: Error | null, rows: any[]) =>
      err ? reject(err) : resolve(rows || [])
    );
  });
}

function getAsync(db: sqlite3.Database, sql: string, params: any[] = []): Promise<any> {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err: Error | null, row: any) =>
      err ? reject(err) : resolve(row)
    );
  });
}

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function removeEmptyDirsUpwards(startDir: string, stopDir: string): void {
  let dir = startDir;
  while (dir.startsWith(stopDir) && dir !== stopDir) {
    try {
      if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) {
        fs.rmdirSync(dir);
        console.log(`  rmdir (empty): ${path.relative(process.cwd(), dir)}`);
      } else {
        break;
      }
    } catch {
      break;
    }
    dir = path.dirname(dir);
  }
}

async function tableExists(db: sqlite3.Database, table: string): Promise<boolean> {
  const row = await getAsync(
    db,
    "SELECT name FROM sqlite_master WHERE type='table' AND name = ?",
    [table]
  );
  return !!row;
}

async function main(): Promise<void> {
  console.log(`Orphan cleanup — mode: ${APPLY ? "APPLY (deleting)" : "DRY-RUN (no changes)"}`);
  console.log(`Data dir: ${DATA_DIR}\n`);

  if (!fs.existsSync(DATA_DIR)) {
    console.error("data/ directory not found. Run from backend/ directory.");
    process.exit(1);
  }

  // Server names from master.db
  const masterPath = path.join(DATA_DIR, "master.db");
  if (!fs.existsSync(masterPath)) {
    console.error("master.db not found.");
    process.exit(1);
  }
  const masterDb = new sqlite3.Database(masterPath, sqlite3.OPEN_READONLY);
  let serverNames: string[] = [];
  try {
    const rows = await allAsync(masterDb, "SELECT name FROM email_servers");
    serverNames = rows.map((r) => r.name);
  } finally {
    masterDb.close();
  }
  console.log(`Configured servers: ${serverNames.join(", ") || "(none)"}\n`);

  let totalOrphans = 0;
  let totalOrphanBytes = 0;
  let totalMissing = 0;

  for (const serverName of serverNames) {
    const serverDbPath = path.join(DATA_DIR, `server_${serverName}.db`);
    const storageDir = path.join(DATA_DIR, serverName);

    if (!fs.existsSync(serverDbPath)) {
      console.warn(`[${serverName}] No DB file (${path.basename(serverDbPath)}) — skipping.`);
      continue;
    }

    const db = new sqlite3.Database(serverDbPath, sqlite3.OPEN_READONLY);
    const referenced = new Set<string>();
    // Companion .html of a mail JSON lives in html/<mailbox>/<base>.html
    // while the JSON lives in emails/<mailbox>/<base>.json.
    const emailsPrefix = path.join(storageDir, "emails") + path.sep;
    try {
      const emailRows = await allAsync(db, "SELECT file_path FROM emails WHERE file_path IS NOT NULL");
      for (const r of emailRows) {
        const abs = path.resolve(r.file_path);
        referenced.add(abs);
        if (abs.startsWith(emailsPrefix) && abs.endsWith(".json")) {
          const rel = abs.slice(emailsPrefix.length).replace(/\.json$/, ".html");
          referenced.add(path.join(storageDir, "html", rel));
        }
      }
      if (await tableExists(db, "attachments")) {
        const attRows = await allAsync(db, "SELECT file_path FROM attachments WHERE file_path IS NOT NULL");
        for (const r of attRows) referenced.add(path.resolve(r.file_path));
      }
      if (await tableExists(db, "attachment_ocr")) {
        const ocrRows = await allAsync(db, "SELECT sandwich_path FROM attachment_ocr WHERE sandwich_path IS NOT NULL");
        for (const r of ocrRows) referenced.add(path.resolve(r.sandwich_path));
      }
    } finally {
      db.close();
    }

    // Reverse check: referenced files missing on disk (report only)
    let missing = 0;
    for (const ref of referenced) {
      if (!fs.existsSync(ref)) {
        missing++;
        if (missing <= 20) console.log(`[${serverName}] DB references missing file: ${path.relative(process.cwd(), ref)}`);
      }
    }
    if (missing > 20) console.log(`[${serverName}] ... and ${missing - 20} more missing files`);
    totalMissing += missing;

    // Forward check: files on disk without DB reference
    let orphans = 0;
    let orphanBytes = 0;
    for (const sub of MANAGED_SUBDIRS) {
      const dir = path.join(storageDir, sub);
      for (const file of walkFiles(dir)) {
        if (!referenced.has(path.resolve(file))) {
          orphans++;
          let size = 0;
          try {
            size = fs.statSync(file).size;
          } catch { /* ignore */ }
          orphanBytes += size;
          const rel = path.relative(process.cwd(), file);
          if (orphans <= 30) console.log(`[${serverName}] orphan: ${rel} (${size} bytes)`);
          if (APPLY) {
            try {
              fs.unlinkSync(file);
              removeEmptyDirsUpwards(path.dirname(file), storageDir);
            } catch (err: any) {
              console.error(`[${serverName}] failed to delete ${rel}:`, err.message);
            }
          }
        }
      }
    }
    if (orphans > 30) console.log(`[${serverName}] ... and ${orphans - 30} more orphans`);
    console.log(
      `[${serverName}] referenced=${referenced.size}, missing-on-disk=${missing}, ` +
      `orphans=${orphans} (${(orphanBytes / 1024).toFixed(1)} KB)${APPLY && orphans > 0 ? " — DELETED" : ""}\n`
    );
    totalOrphans += orphans;
    totalOrphanBytes += orphanBytes;
  }

  // Storage dirs without any configured server (fully orphaned)
  for (const entry of fs.readdirSync(DATA_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (MANAGED_SUBDIRS.includes(entry.name)) continue;
    if (["outbox", "temp", "uploads"].includes(entry.name)) continue;
    if (serverNames.includes(entry.name)) continue;
    const dir = path.join(DATA_DIR, entry.name);
    const files = walkFiles(dir);
    if (files.length === 0) continue;
    console.log(`[?] Storage dir "${entry.name}" has no matching server — ${files.length} file(s), left untouched (manual review).`);
  }

  console.log(
    `\nDone. Total orphans: ${totalOrphans} (${(totalOrphanBytes / 1024 / 1024).toFixed(2)} MB)` +
    `${APPLY ? " — deleted." : " — dry-run, re-run with --apply to delete."} ` +
    `DB rows with missing files: ${totalMissing} (report only).`
  );
}

main().catch((err) => {
  console.error("Cleanup failed:", err);
  process.exit(1);
});
