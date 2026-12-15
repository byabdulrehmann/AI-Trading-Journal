import "server-only";
import { createHash } from "node:crypto";
import { all, now, run } from "./db";

/**
 * Error tracking: every server error, and every error in a signed-in user's browser, is grouped by where it happened
 * and what it says, counted, and shown to administrators. The scheduled status check emails them about new groups and
 * ones that keep growing.
 */

export interface ServerError {
  route: string;
  kind: string;
  name: string;
  message: string;
  digest?: string;
}

/** Numbers, hex ids and quoted values change between occurrences of the same error; blank them so they group. */
export const normalize = (message: string) =>
  message
    .slice(0, 500)
    .replace(/"[^"]*"|'[^']*'/g, "…")
    .replace(/\b[0-9a-f]{8,}\b/gi, "#")
    .replace(/\d+/g, "#");

const fingerprintOf = (e: ServerError) => createHash("sha256").update(`${e.kind}\n${e.route}\n${e.name}\n${normalize(e.message)}`).digest("hex").slice(0, 32);

/** A browser page's path as a pattern: no query or fragment, and ids replaced, so /trades/41 and /trades/97 group. */
export const pagePattern = (pathname: string) =>
  ("/" + pathname.split(/[?#]/)[0].split("/").filter(Boolean).map((seg) => (/^\d+$|^[0-9a-f-]{8,}$/i.test(seg) ? "[id]" : seg.slice(0, 60))).join("/")).slice(0, 200);

/**
 * Records one error. Never throws: it runs while a request is already failing, possibly because the database is down.
 * A group marked fixed that happens again is opened again, and counts as new.
 */
export async function recordError(e: ServerError): Promise<void> {
  const t = now();
  await run(
    `INSERT INTO error_groups (fingerprint, route, kind, name, message, last_digest, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (fingerprint) DO UPDATE SET
       count = CASE WHEN error_groups.resolved_at IS NULL THEN error_groups.count + 1 ELSE 1 END,
       alerted_count = CASE WHEN error_groups.resolved_at IS NULL THEN error_groups.alerted_count ELSE 0 END,
       first_seen = CASE WHEN error_groups.resolved_at IS NULL THEN error_groups.first_seen ELSE excluded.first_seen END,
       message = excluded.message, last_digest = excluded.last_digest, last_seen = excluded.last_seen, resolved_at = NULL`,
    fingerprintOf(e), e.route.slice(0, 200), e.kind.slice(0, 40), e.name.slice(0, 100), e.message.slice(0, 500), e.digest?.slice(0, 100) ?? null, t, t,
  ).catch(() => {}); // the JSON log line written before this is the record when the database can't take one
}

export interface ErrorGroup {
  id: number;
  route: string;
  kind: string;
  name: string;
  message: string;
  lastDigest: string | null;
  count: number;
  firstSeen: string;
  lastSeen: string;
  resolvedAt: string | null;
}
const COLUMNS = `id, route, kind, name, message, last_digest AS "lastDigest", count, first_seen AS "firstSeen", last_seen AS "lastSeen", resolved_at AS "resolvedAt"`;

/** Open groups, most recent first, then the last few marked fixed. */
export async function listErrors(): Promise<{ open: ErrorGroup[]; resolved: ErrorGroup[] }> {
  const [open, resolved] = await Promise.all([
    all<ErrorGroup>(`SELECT ${COLUMNS} FROM error_groups WHERE resolved_at IS NULL ORDER BY last_seen DESC LIMIT 100`),
    all<ErrorGroup>(`SELECT ${COLUMNS} FROM error_groups WHERE resolved_at IS NOT NULL ORDER BY resolved_at DESC LIMIT 20`),
  ]);
  return { open, resolved };
}

/** Marks a group fixed: it leaves the list, and comes back as new if the error happens again. */
export const resolveError = async (id: number) => (await run("UPDATE error_groups SET resolved_at = ? WHERE id = ? AND resolved_at IS NULL", now(), id)) > 0;

/** Open groups seen in the last day, for the status page. */
export const recentErrorCount = async () =>
  Number((await all<{ n: number }>("SELECT COUNT(*) AS n FROM error_groups WHERE resolved_at IS NULL AND last_seen >= ?", new Date(Date.now() - 86_400_000).toISOString()))[0]?.n ?? 0);

/**
 * Groups to tell the administrators about: never reported, or grown tenfold since the last report (10, 100, 1,000…),
 * so a flood is reported a few times, not on every check. `markReported` is called once the email went out.
 */
export async function errorsToReport(): Promise<{ groups: (ErrorGroup & { isNew: boolean })[]; markReported: () => Promise<void> }> {
  const rows = await all<ErrorGroup & { alertedCount: number }>(
    `SELECT ${COLUMNS}, alerted_count AS "alertedCount" FROM error_groups WHERE resolved_at IS NULL AND (alerted_count = 0 OR count >= alerted_count * 10) ORDER BY last_seen DESC LIMIT 20`,
  );
  return {
    groups: rows.map(({ alertedCount, ...g }) => ({ ...g, isNew: alertedCount === 0 })),
    markReported: async () => {
      for (const g of rows) await run("UPDATE error_groups SET alerted_count = ? WHERE id = ?", g.count, g.id);
    },
  };
}

/** Fixed groups that stayed quiet for 90 days are forgotten, so the table only holds errors someone may still care about. */
export const pruneErrors = () => run("DELETE FROM error_groups WHERE resolved_at IS NOT NULL AND last_seen < ?", new Date(Date.now() - 90 * 86_400_000).toISOString());
