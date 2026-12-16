import "server-only";
import { createHash } from "node:crypto";
import { all, now, run } from "../db";

/**
 * Answers already given, so the same question asked again against the same records doesn't go to a model again:
 * no cost, and an answer in milliseconds.
 *
 * An answer is reused only for the same account and the same context fingerprint: the prompt version, the model,
 * the whole (masked) system prompt with the trader record and the records found, and the conversation so far. Any
 * change to those (a new trade, an edited note, a new prompt) makes a new fingerprint, so a stale answer can't come
 * back. Within one fingerprint the question matches exactly (after tidying case and spaces) or by meaning (vector
 * similarity of at least SIMILAR).
 *
 * Always per account: every prompt here carries that account's own record, so no answer is safe to share.
 */

// High on purpose: "why did I win on gold" and "why did I lose on gold" sit close together for a small model.
// Lower it only when traces show missed repeats, and watch the eval's paraphrase cases when you do.
export const SIMILAR = 0.96;
export const TTL_DAYS = 7;
const PER_USER = 200;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const normalise = (q: string) => q.toLowerCase().replace(/\s+/g, " ").replace(/[\s?!.]+$/, "").trim();
export const questionHash = (q: string) => sha(normalise(q));

export function contextFingerprint(parts: { promptVersion: string; model: string; system: string; history: { role: string; content: string }[] }): string {
  return sha(JSON.stringify([parts.promptVersion, parts.model, parts.system, parts.history]));
}

const cutoff = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

export interface CacheHit {
  answer: string;
  /** What the original answer cost, so the trace can count the saving. */
  costUsd: number | null;
  match: "exact" | "semantic";
}

export async function lookup(userId: number, question: string, vector: Float32Array | null, fp: string): Promise<CacheHit | null> {
  const fresh = cutoff(TTL_DAYS);
  let row = (
    await all<{ id: number; answer: string; cost_usd: number | null }>(
      "SELECT id, answer, cost_usd FROM ai_cache WHERE user_id = ? AND context_fp = ? AND question_hash = ? AND created_at > ? ORDER BY id DESC LIMIT 1",
      userId, fp, questionHash(question), fresh,
    )
  )[0];
  let match: CacheHit["match"] = "exact";
  if (!row && vector) {
    const [near] = await all<{ id: number; answer: string; cost_usd: number | null; distance: number }>(
      "SELECT id, answer, cost_usd, question_vec <=> ?::vector AS distance FROM ai_cache WHERE user_id = ? AND context_fp = ? AND created_at > ? AND question_vec IS NOT NULL ORDER BY distance LIMIT 1",
      `[${Array.from(vector).join(",")}]`, userId, fp, fresh,
    );
    if (near && 1 - near.distance >= SIMILAR) {
      row = near;
      match = "semantic";
    }
  }
  if (!row) return null;
  await run("UPDATE ai_cache SET hits = hits + 1, last_hit_at = ? WHERE id = ?", now(), row.id);
  return { answer: row.answer, costUsd: row.cost_usd, match };
}

export async function store(userId: number, question: string, vector: Float32Array | null, fp: string, model: string, answer: string, costUsd: number | null) {
  await run(
    "INSERT INTO ai_cache (user_id, question_hash, question_vec, context_fp, model, answer, cost_usd, created_at) VALUES (?, ?, ?::vector, ?, ?, ?, ?, ?)",
    userId, questionHash(question), vector ? `[${Array.from(vector).join(",")}]` : null, fp, model, answer, costUsd, now(),
  );
  // Least recently used out first, once an account passes its share.
  await run(
    `DELETE FROM ai_cache WHERE user_id = ? AND id NOT IN (SELECT id FROM ai_cache WHERE user_id = ? ORDER BY COALESCE(last_hit_at, created_at) DESC LIMIT ${PER_USER})`,
    userId, userId,
  );
}

/** Drops expired answers; run by the scheduled job. */
export const pruneCache = () => run("DELETE FROM ai_cache WHERE created_at <= ?", cutoff(TTL_DAYS));
