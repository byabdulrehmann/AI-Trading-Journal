import "server-only";
import { claim, getSetting, now, one, putSetting } from "./db";
import { emails, notify } from "./email";
import { sharingOwnerKey } from "./ai/key";
import { hasFredKey, refreshFred } from "./market/fred";
import { refreshCot } from "./market/cot";
import { refreshDbnomics } from "./market/dbnomics";
import { refreshEcb } from "./market/ecb";
import { marketData } from "./market/provider";
import { errorsToReport, pruneErrors, recentErrorCount } from "./errors";
import { budgetToReport, costReport, getBudget } from "./ai/usage";
import { openCircuits } from "./ai/gateway";
import { reindexAll } from "./ai/rag";
import { pruneCache } from "./ai/cache";
import { pruneSamples } from "./ai/trace";
import { refreshCalendar } from "./news";
import { lastLocalBackup } from "./backup";

/**
 * Whether each part of the site is working, for administrators and for the scheduled check that emails them when
 * something breaks. Only what the server can see: whether the whole site is up is watched from outside, by an uptime
 * service pinging /api/health (docs/DEPLOY.md).
 */
export type CheckState = "ok" | "warn" | "down" | "off";
export interface Check {
  id: string;
  label: string;
  state: CheckState;
  detail: string;
  /** When the data was last updated, where that applies. */
  at?: string | null;
}

const DAY = 86_400_000;
const ago = (iso: string | null | undefined) => (iso ? Date.now() - Date.parse(iso) : Infinity);
const millis = (v: string | null | undefined) => (v && Number(v) > 0 ? new Date(Number(v)).toISOString() : null);

/** A market feed: broken when its last try failed, late when its data is older than `staleAfter`. */
function feed(id: string, label: string, at: string | null, error: string | null, staleAfter: number, off?: string): Check {
  if (off) return { id, label, state: "off", detail: off, at };
  if (error) return { id, label, state: "down", detail: error, at };
  if (!at) return { id, label, state: "warn", detail: "No data saved yet.", at };
  if (ago(at) > staleAfter) return { id, label, state: "warn", detail: `Not updated for ${Math.floor(ago(at) / DAY)} days.`, at };
  return { id, label, state: "ok", detail: "Up to date.", at };
}

async function database(): Promise<Check> {
  try {
    await one("SELECT 1");
    return { id: "database", label: "Database", state: "ok", detail: "Answering." };
  } catch (err) {
    return { id: "database", label: "Database", state: "down", detail: err instanceof Error ? err.message.slice(0, 200) : "Not answering." };
  }
}

function email(): Check {
  if (process.env.RESEND_API_KEY) return { id: "email", label: "Email", state: "ok", detail: "Sent through Resend." };
  if (process.env.APP_OUTBOX_DIR) return { id: "email", label: "Email", state: "warn", detail: "Saved to a folder, not sent: a testing setup." };
  return { id: "email", label: "Email", state: "warn", detail: "Not sent: printed to the server log. Set RESEND_API_KEY." };
}

async function voice(): Promise<Check> {
  const url = process.env.VOICE_SERVICE_URL;
  if (!url) return { id: "voice", label: "Coach voice service", state: "off", detail: "Not set up: replies use each browser's own voice." };
  try {
    const res = await fetch(`${url.replace(/\/$/, "")}/health`, { signal: AbortSignal.timeout(5000), cache: "no-store" });
    return res.ok
      ? { id: "voice", label: "Coach voice service", state: "ok", detail: "Answering." }
      : { id: "voice", label: "Coach voice service", state: "down", detail: `Answered ${res.status}.` };
  } catch {
    return { id: "voice", label: "Coach voice service", state: "down", detail: "Not reachable." };
  }
}

const BACKUP_LATE = 36 * 3_600_000; // nightly at 02:17 UTC, with room for one slow or late run

/**
 * The nightly backup runs on GitHub (backup.yml), so its result is read from GitHub's Actions API with a read-only
 * token (GITHUB_STATUS_TOKEN, for GITHUB_REPOSITORY). A run that ends green without its Dump step ran without the
 * backup secrets and saved nothing, so it counts as a failure.
 */
async function backups(): Promise<Check> {
  const base = { id: "backup", label: "Nightly backup" } as const;
  if (process.env.LOCAL_BACKUP_DIR) {
    const last = await lastLocalBackup();
    const mb = last.bytes ? ` (${(last.bytes / 1_048_576).toFixed(1)} MB)` : "";
    if (!process.env.DATABASE_URL) return { ...base, state: "off", detail: "Local backups need a Postgres DATABASE_URL." };
    if (last.error) return { ...base, state: "down", detail: `The last local backup failed: ${last.error}`, at: last.at };
    if (!last.at) return { ...base, state: "warn", detail: "No local backup yet: the first runs about a minute after the server starts.", at: null };
    if (ago(last.at) > BACKUP_LATE) return { ...base, state: "down", detail: `No local backup for ${Math.floor(ago(last.at) / 3_600_000)} hours: is the server running?`, at: last.at };
    return { ...base, state: "ok", detail: `Saved to this computer and read back${mb}.`, at: last.at };
  }
  const token = process.env.GITHUB_STATUS_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!token || !repo) return { ...base, state: "off", detail: "Not watched: set GITHUB_STATUS_TOKEN and GITHUB_REPOSITORY (docs/DEPLOY.md)." };
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return { ...base, state: "warn", detail: "GITHUB_REPOSITORY should look like owner/repository." };
  const gh = async <T,>(path: string): Promise<T> => {
    const res = await fetch(`https://api.github.com/repos/${repo}/actions/${path}`, {
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    });
    if (!res.ok) throw new Error(res.status === 401 || res.status === 403 || res.status === 404 ? "GitHub refused the token: it needs read access to Actions on this repository." : `GitHub answered ${res.status}.`);
    return (await res.json()) as T;
  };
  try {
    type Run = { id: number; conclusion: string | null; updated_at: string; html_url: string };
    const { workflow_runs: runs } = await gh<{ workflow_runs: Run[] }>("workflows/backup.yml/runs?status=completed&per_page=10");
    const last = runs[0];
    if (!last) return { ...base, state: "down", detail: "No backup has run yet." };
    const dumped = async (run: Run) => run.conclusion === "success" && (await gh<{ jobs: { steps?: { name: string; conclusion: string | null }[] }[] }>(`runs/${run.id}/jobs`)).jobs.some((j) => j.steps?.some((s) => s.name === "Dump" && s.conclusion === "success"));
    if (last.conclusion !== "success") return { ...base, state: "down", detail: `The last backup failed (${last.conclusion}). See ${last.html_url}`, at: last.updated_at };
    if (!(await dumped(last))) return { ...base, state: "down", detail: "The last run saved nothing: BACKUP_DATABASE_URL or BACKUP_PASSPHRASE isn't set on GitHub.", at: last.updated_at };
    if (ago(last.updated_at) > BACKUP_LATE) return { ...base, state: "down", detail: `No backup for ${Math.floor(ago(last.updated_at) / 3_600_000)} hours: check the Database backup workflow on GitHub.`, at: last.updated_at };
    return { ...base, state: "ok", detail: "Saved and test-restored.", at: last.updated_at };
  } catch (err) {
    return { ...base, state: "warn", detail: err instanceof Error && err.name !== "TimeoutError" ? err.message : "GitHub didn't answer in time.", };
  }
}

async function aiBudget(): Promise<Check> {
  const base = { id: "ai-budget", label: "AI budget" } as const;
  const budget = await getBudget().catch(() => null);
  if (!budget) return { ...base, state: "off", detail: "No monthly budget set: set one under AI cost." };
  const spent = (await costReport()).thisMonth.costUsd;
  const detail = `$${spent.toFixed(2)} of $${budget.toFixed(2)} this month.`;
  // Not "down": pausing is the budget doing its job, and the budget email already went out.
  return { ...base, state: spent >= budget * 0.8 ? "warn" : "ok", detail: spent >= budget ? `The site's key is paused until next month: ${detail}` : detail };
}

async function serverErrors(): Promise<Check> {
  const n = await recentErrorCount().catch(() => 0);
  return n
    ? { id: "errors", label: "Errors", state: "warn", detail: `${n} kind${n === 1 ? "" : "s"} of error in the last day. See Errors below.` }
    : { id: "errors", label: "Errors", state: "ok", detail: "None in the last day." };
}

async function sharedAi(): Promise<Check> {
  if (!process.env.ANTHROPIC_API_KEY) return { id: "ai", label: "Shared AI key", state: "off", detail: "Not set: users need their own key or the in-browser model." };
  return (await sharingOwnerKey())
    ? { id: "ai", label: "Shared AI key", state: "ok", detail: "Set, and shared with every account." }
    : { id: "ai", label: "Shared AI key", state: "ok", detail: "Set, for administrators only." };
}

/** AI models whose circuit breaker is open: they failed repeatedly and are skipped for a moment. */
async function aiModels(): Promise<Check> {
  const open = await openCircuits();
  return open.length
    ? { id: "ai-models", label: "AI models", state: "warn", detail: `Failing, paused for a moment: ${open.join(", ")}. Requests go to the fallback models.` }
    : { id: "ai-models", label: "AI models", state: "ok", detail: "No circuit open." };
}

const REINDEXED = "rag:reindexed";

/** The coach's search index: re-indexed daily by the scheduled job. */
async function searchIndex(): Promise<Check> {
  const at = await getSetting(REINDEXED);
  if (!at) return { id: "rag", label: "Coach search index", state: process.env.NODE_ENV === "production" ? "warn" : "off", detail: "Not re-indexed yet: it runs once a day.", at: null };
  return ago(at) > 2 * DAY
    ? { id: "rag", label: "Coach search index", state: "warn", detail: `Not re-indexed for ${Math.floor(ago(at) / DAY)} days.`, at }
    : { id: "rag", label: "Coach search index", state: "ok", detail: "Re-indexed in the last day.", at };
}

/** Every check, in the order the status page shows them. Reads only; nothing is fetched from the market feeds. */
export async function runChecks(): Promise<Check[]> {
  // With the database down every read fails; the database check says so, and the feeds just show no data.
  const safe = <T,>(p: Promise<T>) => p.catch(() => undefined);
  const [cot, fredAt, dbnAt, ecbAt, calAt] = await Promise.all([
    safe(one<{ d: string | null }>("SELECT MAX(report_date) AS d FROM cot_reports")),
    safe(getSetting("fred:fetched")),
    safe(getSetting("dbnomics:fetched")),
    // ECB rates are saved against the euro, one series per currency; the dollar's is always fetched.
    safe(one<{ t: number | null }>("SELECT MAX(time) AS t FROM price_bars WHERE symbol = 'ecb:USD' AND timeframe = 'D1'")),
    safe(getSetting("calendar:checked")),
  ]);
  const err = async (k: string) => (await safe(getSetting(`${k}:error`))) ?? null;
  return [
    await database(),
    email(),
    await voice(),
    await sharedAi(),
    await aiBudget(),
    await aiModels(),
    await searchIndex(),
    await serverErrors(),
    await backups(),
    // The CFTC publishes weekly; ECB rates skip weekends and holidays; the others are fetched daily.
    feed("cot", "Positioning (CFTC)", cot?.d ?? null, await err("cot"), 14 * DAY),
    feed("fred", "Macro data (FRED)", millis(fredAt), await err("fred"), 3 * DAY, (await hasFredKey().catch(() => false)) ? undefined : "No FRED key: set one under Market data."),
    feed("dbnomics", "Inflation data (DBnomics)", millis(dbnAt), await err("dbnomics"), 3 * DAY),
    feed("ecb", "Exchange rates (ECB)", ecbAt?.t ? new Date(ecbAt.t * 1000).toISOString() : null, await err("ecb"), 5 * DAY),
    feed("calendar", "Economic calendar", calAt ?? null, await err("calendar"), 2 * DAY, marketData() ? undefined : "No market-data provider set."),
  ];
}

/** Brings the market feeds up to date first, so a quiet site's data doesn't go stale just because nobody looked. */
export async function refreshFeeds() {
  await Promise.allSettled([refreshCot(), refreshFred(), refreshDbnomics(), refreshEcb(), marketData() ? refreshCalendar() : null]);
}

/* ---------- the scheduled check ---------- */

const LAST_RUN = "status:last-run";
const ALERTED = "status:alerted";

export const lastScheduledRun = () => getSetting(LAST_RUN);

const adminEmails = () => (process.env.ADMIN_EMAILS ?? "").split(",").map((e) => e.trim()).filter(Boolean);

/**
 * Runs every check and emails the administrators about what changed since the last run: newly broken parts, and
 * parts that recovered. A part that stays broken is reported once, not on every run.
 */
export async function scheduledCheck(): Promise<{ checks: Check[]; alerted: string[]; recovered: string[] }> {
  await refreshFeeds();
  const checks = await runChecks();
  const before = new Set<string>(JSON.parse((await getSetting(ALERTED)) ?? "[]") as string[]);
  const broken = checks.filter((c) => c.state === "down");
  const alerted = broken.filter((c) => !before.has(c.id));
  const recovered = [...before].filter((id) => !broken.some((c) => c.id === id));
  if (alerted.length || recovered.length) {
    const sent = await Promise.all(adminEmails().map((to) => notify(emails.statusChanged(to, alerted, checks.filter((c) => recovered.includes(c.id))))));
    // Only remember what was reported when someone actually got it; otherwise the next run tries again.
    if (sent.some(Boolean)) await putSetting(ALERTED, JSON.stringify(broken.map((c) => c.id)));
  }
  await reportErrors();
  await reportBudget();
  await pruneErrors();
  await aiHousekeeping();
  await putSetting(LAST_RUN, now());
  return { checks, alerted: alerted.map((c) => c.id), recovered };
}

/** One email for every new or fast-growing kind of server error since the last check. */
async function reportErrors() {
  const { groups, markReported } = await errorsToReport();
  if (!groups.length) return;
  const sent = await Promise.all(adminEmails().map((to) => notify(emails.newErrors(to, groups))));
  if (sent.some(Boolean)) await markReported();
}

/** Emails the administrators when the shared key's spend reaches 80% and 100% of the monthly budget, once each a month. */
async function reportBudget() {
  const due = await budgetToReport();
  if (!due) return;
  const sent = await Promise.all(adminEmails().map((to) => notify(emails.aiBudget(to, due.spent, due.budget, due.level))));
  if (sent.some(Boolean)) await due.markReported();
}

/** Once a day: the coach's search index brought up to date, expired cached answers and old prompt samples dropped. */
async function aiHousekeeping() {
  if (!(await claim("rag-reindex", DAY - 60_000))) return;
  const done = await reindexAll();
  console.info(`[rag] re-indexed ${done.users} accounts and the help pages, ${done.chunks} chunks embedded`);
  await pruneCache();
  await pruneSamples();
  await putSetting(REINDEXED, now());
}

export const CHECK_EVERY = 15 * 60_000;
const g = globalThis as unknown as { __appStatusTimer?: NodeJS.Timeout };

/**
 * Runs the scheduled check every 15 minutes inside the server, started once at boot in production. With several app
 * processes, claim() lets only one of them run each round. A failed round is logged and the next one tries again.
 */
export function startScheduledChecks() {
  if (g.__appStatusTimer) return;
  const round = async () => {
    try {
      if (await claim("status-check", CHECK_EVERY - 60_000)) await scheduledCheck();
    } catch (err) {
      console.error("[status] scheduled check failed:", err instanceof Error ? err.message : err);
    }
  };
  g.__appStatusTimer = setInterval(round, CHECK_EVERY);
  g.__appStatusTimer.unref();
  setTimeout(round, 60_000).unref(); // first round soon after boot, once the server is answering
}
