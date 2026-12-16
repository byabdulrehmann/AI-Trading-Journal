import "server-only";
import { all, getSetting, now, putSetting, run } from "../db";

/**
 * One row per coach request in ai_traces: how long each stage took, tokens, cost, and what each stage decided. It
 * holds no conversation text, only sizes, so it can be kept and read freely. When an administrator turns on prompt
 * samples, the masked prompt is kept too, for 7 days, to see what a costly request actually sent.
 *
 * Admin → AI cost reads it (pipelineReport) to decide with data: which prompt version costs most, where the input
 * tokens go (base record, records found, history), how often the cache answers, and how often a stage stops a reply.
 */

export type Outcome = "answered" | "repaired" | "replaced" | "cached" | "blocked" | "refused" | "failed" | "stopped" | "browser";

export interface Trace {
  userId: number;
  promptVersion: string;
  provider: string | null;
  model: string | null;
  outcome: Outcome;
  cache: "hit_exact" | "hit_semantic" | "miss" | "skip";
  guardFlags: string[];
  outputFlags: string[];
  retries: number;
  fallback: string | null;
  chunks: Record<string, number>;
  systemChars: number;
  recordsChars: number;
  historyChars: number;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  tokensEstimated: boolean;
  costUsd: number | null;
  savedUsd: number | null;
  ms: { guard?: number; retrieve?: number; cache?: number; firstToken?: number | null; total: number };
  promptSample: string | null;
}

export const SAMPLES_SETTING = "ai:prompt-samples";
const SAMPLE_DAYS = 7;
export const promptSamplesOn = async () => (await getSetting(SAMPLES_SETTING)) === "on";
export const setPromptSamples = (on: boolean) => putSetting(SAMPLES_SETTING, on ? "on" : "off");

/** Never throws: losing a trace must not lose the reply. */
export async function saveTrace(t: Trace): Promise<void> {
  await run(
    `INSERT INTO ai_traces (user_id, prompt_version, provider, model, outcome, cache, guard_flags, output_flags, retries, fallback, chunks,
       system_chars, records_chars, history_chars, input_tokens, output_tokens, cache_read_tokens, tokens_estimated, cost_usd, saved_usd,
       guard_ms, retrieve_ms, cache_ms, first_token_ms, total_ms, prompt_sample, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    t.userId, t.promptVersion, t.provider, t.model, t.outcome, t.cache, JSON.stringify(t.guardFlags), JSON.stringify(t.outputFlags), t.retries, t.fallback,
    JSON.stringify(t.chunks), t.systemChars, t.recordsChars, t.historyChars, t.inputTokens, t.outputTokens, t.cacheReadTokens, t.tokensEstimated,
    t.costUsd, t.savedUsd, t.ms.guard ?? null, t.ms.retrieve ?? null, t.ms.cache ?? null, t.ms.firstToken ?? null, t.ms.total, t.promptSample, now(),
  ).catch((err) => console.error("[ai-trace] not recorded:", err instanceof Error ? err.message : err));
  // One line per request for the server log too, so a log drain can alert without reading the database.
  console.info(`[ai-trace] ${t.outcome} ${t.provider ?? "-"}/${t.model ?? "-"} cache=${t.cache} in=${t.inputTokens ?? "?"} out=${t.outputTokens ?? "?"} cost=${t.costUsd ?? "?"} ${t.ms.total}ms`);
}

/** Drops prompt samples past their week; run by the scheduled job. The rest of the trace stays. */
export const pruneSamples = () => run("UPDATE ai_traces SET prompt_sample = NULL WHERE prompt_sample IS NOT NULL AND created_at <= ?", new Date(Date.now() - SAMPLE_DAYS * 86_400_000).toISOString());

export interface PipelineReport {
  days: number;
  requests: number;
  outcomes: { outcome: string; count: number }[];
  cache: { hits: number; misses: number; savedUsd: number };
  /** Milliseconds, median and 95th percentile, over requests that reached the stage. */
  latency: { stage: string; p50: number | null; p95: number | null }[];
  byVersion: { promptVersion: string; requests: number; avgInputTokens: number | null; costUsd: number }[];
  /** Average characters each part adds to the prompt: what to trim first. */
  promptParts: { base: number; records: number; history: number } | null;
  retries: number;
  fallbacks: number;
  /** How often each guard or output rule fired. */
  flags: { flag: string; count: number }[];
  /** The most expensive requests, to read what made them costly. */
  costliest: { id: number; createdAt: string; model: string | null; inputTokens: number | null; outputTokens: number | null; costUsd: number; recordsChars: number; historyChars: number; hasSample: boolean }[];
  samplesOn: boolean;
}

export async function pipelineReport(days = 30): Promise<PipelineReport> {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const [totals] = await all<{ requests: number; retries: number; fallbacks: number; hits: number; misses: number; saved: number }>(
    `SELECT COUNT(*)::int AS requests, COALESCE(SUM(retries), 0)::int AS retries, COUNT(fallback)::int AS fallbacks,
       COUNT(*) FILTER (WHERE cache LIKE 'hit%')::int AS hits, COUNT(*) FILTER (WHERE cache = 'miss')::int AS misses, COALESCE(SUM(saved_usd), 0) AS saved
     FROM ai_traces WHERE created_at > ?`,
    since,
  );
  const outcomes = await all<{ outcome: string; count: number }>("SELECT outcome, COUNT(*)::int AS count FROM ai_traces WHERE created_at > ? GROUP BY outcome ORDER BY count DESC", since);
  const latency = await Promise.all(
    (["guard_ms", "retrieve_ms", "cache_ms", "first_token_ms", "total_ms"] as const).map(async (col) => {
      const [r] = await all<{ p50: number | null; p95: number | null }>(
        `SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY ${col}) AS p50, percentile_cont(0.95) WITHIN GROUP (ORDER BY ${col}) AS p95 FROM ai_traces WHERE created_at > ? AND ${col} IS NOT NULL`,
        since,
      );
      return { stage: col.replace(/_ms$/, ""), p50: r.p50 === null ? null : Math.round(r.p50), p95: r.p95 === null ? null : Math.round(r.p95) };
    }),
  );
  const byVersion = await all<{ promptVersion: string; requests: number; avgInputTokens: number | null; costUsd: number }>(
    `SELECT prompt_version AS "promptVersion", COUNT(*)::int AS requests, ROUND(AVG(input_tokens))::int AS "avgInputTokens", COALESCE(SUM(cost_usd), 0) AS "costUsd"
     FROM ai_traces WHERE created_at > ? GROUP BY prompt_version ORDER BY "costUsd" DESC`,
    since,
  );
  const [parts] = await all<{ n: number; system: number; records: number; history: number }>(
    `SELECT COUNT(*)::int AS n, AVG(system_chars) AS system, AVG(records_chars) AS records, AVG(history_chars) AS history FROM ai_traces WHERE created_at > ? AND system_chars > 0`,
    since,
  );
  const flagRows = await all<{ guard_flags: string; output_flags: string }>("SELECT guard_flags, output_flags FROM ai_traces WHERE created_at > ? AND (guard_flags <> '[]' OR output_flags <> '[]')", since);
  const flagCounts = new Map<string, number>();
  for (const r of flagRows) for (const f of [...JSON.parse(r.guard_flags), ...JSON.parse(r.output_flags)] as string[]) flagCounts.set(f, (flagCounts.get(f) ?? 0) + 1);
  const costliest = await all<PipelineReport["costliest"][number]>(
    `SELECT id, created_at AS "createdAt", model, input_tokens AS "inputTokens", output_tokens AS "outputTokens", cost_usd AS "costUsd",
       records_chars AS "recordsChars", history_chars AS "historyChars", prompt_sample IS NOT NULL AS "hasSample"
     FROM ai_traces WHERE created_at > ? AND cost_usd IS NOT NULL ORDER BY cost_usd DESC LIMIT 10`,
    since,
  );
  return {
    days,
    requests: totals.requests,
    outcomes,
    cache: { hits: totals.hits, misses: totals.misses, savedUsd: totals.saved },
    latency,
    byVersion,
    promptParts: parts.n ? { base: Math.round(parts.system - parts.records), records: Math.round(parts.records), history: Math.round(parts.history) } : null,
    retries: totals.retries,
    fallbacks: totals.fallbacks,
    flags: [...flagCounts].map(([flag, count]) => ({ flag, count })).sort((a, b) => b.count - a.count),
    costliest,
    samplesOn: await promptSamplesOn(),
  };
}

/** One trace's masked prompt sample, for an administrator reading why a request was costly. */
export async function promptSample(id: number): Promise<string | null> {
  return (await all<{ prompt_sample: string | null }>("SELECT prompt_sample FROM ai_traces WHERE id = ?", id))[0]?.prompt_sample ?? null;
}
