import "server-only";
import { execFile } from "node:child_process";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { claim, getSetting, now, putSetting } from "./db";

/**
 * Daily backups of a self-hosted Postgres to a local folder (LOCAL_BACKUP_DIR), for a database with no GitHub backup
 * job, such as the one in Docker on this computer. Each dump is read back with pg_restore --list before it counts, and
 * the newest KEEP are kept. pg_dump and pg_restore come from PG_BIN, or from PATH when it isn't set.
 */
const run = promisify(execFile);
const HOUR = 3_600_000;
export const BACKUP_EVERY = 23 * HOUR; // a day, a little early so the time of day doesn't drift later
export const KEEP = 14;
const AT = "backup:local:at";
const ERROR = "backup:local:error";
const SIZE = "backup:local:size";

const tool = (name: string) => (process.env.PG_BIN ? path.join(process.env.PG_BIN, name) : name);

/** The connection without its password, which goes in PGPASSWORD so it never shows in the process list. */
function connection() {
  const url = new URL(process.env.DATABASE_URL!);
  const password = decodeURIComponent(url.password);
  url.password = "";
  return { url: url.toString(), env: { ...process.env, PGPASSWORD: password } };
}

export async function backupNow(): Promise<{ file: string; bytes: number }> {
  const dir = process.env.LOCAL_BACKUP_DIR;
  if (!dir || !process.env.DATABASE_URL) throw new Error("Set LOCAL_BACKUP_DIR and DATABASE_URL to back up locally.");
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `journal-${new Date().toISOString().slice(0, 16).replace(":", "-")}.dump`);
  const partial = `${file}.partial`; // a dump cut short never looks like a finished backup
  const { url, env } = connection();
  try {
    await run(tool("pg_dump"), ["--format=custom", "--no-owner", `--file=${partial}`, `--dbname=${url}`], { env, timeout: 30 * 60_000 });
    await run(tool("pg_restore"), ["--list", partial], { timeout: 5 * 60_000, maxBuffer: 64 * 1024 * 1024 });
    await rename(partial, file);
  } catch (err) {
    await rm(partial, { force: true });
    throw err;
  }
  const backups = (await readdir(dir)).filter((f) => /^journal-.*\.dump$/.test(f)).sort();
  for (const old of backups.slice(0, -KEEP)) await rm(path.join(dir, old));
  return { file, bytes: (await stat(file)).size };
}

/** One attempt, at most once an hour across processes; skipped while the last good backup is under a day old. */
export async function backupIfDue() {
  if (!(await claim("local-backup", HOUR - 60_000))) return;
  const last = await getSetting(AT);
  if (last && Date.now() - Date.parse(last) < BACKUP_EVERY) return;
  try {
    const { file, bytes } = await backupNow();
    await putSetting(AT, now());
    await putSetting(SIZE, String(bytes));
    await putSetting(ERROR, "");
    console.info(`[backup] saved ${file} (${bytes} bytes)`);
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err)).replace(/postgres(ql)?:\/\/\S+/g, "the database").slice(0, 300);
    await putSetting(ERROR, message);
    console.error("[backup] failed:", message);
  }
}

export async function lastLocalBackup() {
  const [at, error, size] = await Promise.all([getSetting(AT), getSetting(ERROR), getSetting(SIZE)]);
  return { at, error: error || null, bytes: size ? Number(size) : null };
}

const g = globalThis as unknown as { __appBackupTimer?: NodeJS.Timeout };

/** Checks hourly whether a backup is due, so a computer that was asleep catches up soon after it wakes. */
export function startLocalBackups() {
  if (g.__appBackupTimer) return;
  const round = () => backupIfDue().catch((err) => console.error("[backup] check failed:", err instanceof Error ? err.message : err));
  g.__appBackupTimer = setInterval(round, HOUR);
  g.__appBackupTimer.unref();
  setTimeout(round, 60_000).unref();
}
