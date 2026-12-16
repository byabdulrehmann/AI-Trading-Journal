import "server-only";
import { all, deleteSetting, getSetting, now, putSetting, run } from "../db";
import { currentAiCaller } from "./key";

/**
 * What the site's shared Anthropic key costs. Each answered request records its token counts and an estimate from
 * Anthropic's list prices; users' own keys, free keys and the in-browser model cost the site nothing and aren't recorded.
 * Anthropic's console bill is the real figure: this is for seeing who and what drives it.
 */

/** US dollars per million tokens: input, output, cache read (prompt-cache hits). Cache writes cost 1.25 × input. */
// shortcut: list prices as of 2026-12; check https://www.anthropic.com/pricing when Anthropic changes them.
const PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2 },
  "claude-fable-5-1": { input: 10, output: 50, cacheRead: 1 },
  "claude-fable-5": { input: 10, output: 50, cacheRead: 1 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-7": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-6": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2 },
  "claude-sonnet-4-6": { input: 3, output: 15, cacheRead: 0.3 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 },
  "claude-haiku-4-5": { input: 1, output: 5, cacheRead: 0.1 },
};

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

/** The estimated cost in dollars, or null for a model with no known price. A dated id (claude-x-20260101) uses its family's price. */
export function estimateCost(model: string, u: Usage): number | null {
  const p = PRICES[model] ?? PRICES[model.replace(/-\d{8}$/, "")];
  if (!p) return null;
  // Claude Haiku 5.5 costs five times as much once the prompt passes 100K tokens.
  const prompt = u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
  const k = model.startsWith("claude-haiku-5-5") && prompt > 100_000 ? 5 : 1;
  return (k * (u.input_tokens * p.input + (u.cache_read_input_tokens ?? 0) * p.cacheRead + (u.cache_creation_input_tokens ?? 0) * p.input * 1.25 + u.output_tokens * p.output)) / 1e6;
}

/** Records one answered request, when the shared key paid for it. Never throws: a lost record must not lose the reply. */
export async function recordUsage(model: string, u: Usage): Promise<void> {
  const caller = currentAiCaller();
  if (!caller?.sharedAnthropic) return;
  await run(
    "INSERT INTO ai_usage (user_id, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    caller.userId, model, u.input_tokens, u.output_tokens, u.cache_read_input_tokens ?? 0, u.cache_creation_input_tokens ?? 0, estimateCost(model, u), now(),
  ).catch((err) => console.error("[ai-usage] not recorded:", err instanceof Error ? err.message : err));
}

export interface CostRow {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  /** Requests on a model with no known price, left out of costUsd. */
  unpriced: number;
}
export interface CostReport {
  thisMonth: CostRow;
  lastMonth: CostRow;
  /** UTC days of the last 30, oldest first, only days with requests. */
  days: ({ day: string } & CostRow)[];
  /** This month, most expensive first. A deleted account shows as null. */
  users: ({ userId: number | null; email: string | null } & CostRow)[];
  models: ({ model: string } & CostRow)[];
  /** Coach replies this month by where they came from, so free use is visible next to paid. */
  replies: { provider: string; count: number }[];
}

// SUM of a BIGINT is NUMERIC in Postgres, which arrives as a string: cast back.
const SUMS = `COUNT(*) AS requests, COALESCE(SUM(input_tokens + cache_read_tokens + cache_write_tokens), 0)::bigint AS "inputTokens",
  COALESCE(SUM(output_tokens), 0)::bigint AS "outputTokens", COALESCE(SUM(cost_usd), 0) AS "costUsd", COUNT(*) - COUNT(cost_usd) AS unpriced`;

export async function costReport(at = new Date()): Promise<CostReport> {
  const month = at.toISOString().slice(0, 7);
  const prev = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
  const since = new Date(at.getTime() - 29 * 86_400_000).toISOString().slice(0, 10);
  const total = async (m: string) => (await all<CostRow>(`SELECT ${SUMS} FROM ai_usage WHERE created_at LIKE ?`, `${m}%`))[0];
  const [thisMonth, lastMonth, days, users, models, replies] = await Promise.all([
    total(month),
    total(prev),
    all<{ day: string } & CostRow>(`SELECT SUBSTR(created_at, 1, 10) AS day, ${SUMS} FROM ai_usage WHERE created_at >= ? GROUP BY day ORDER BY day`, since),
    all<{ userId: number | null; email: string | null } & CostRow>(
      `SELECT a.user_id AS "userId", u.email, ${SUMS}
       FROM ai_usage a LEFT JOIN users u ON u.id = a.user_id WHERE a.created_at LIKE ? GROUP BY a.user_id, u.email ORDER BY "costUsd" DESC LIMIT 50`,
      `${month}%`,
    ),
    all<{ model: string } & CostRow>(`SELECT model, ${SUMS} FROM ai_usage WHERE created_at LIKE ? GROUP BY model ORDER BY "costUsd" DESC`, `${month}%`),
    all<{ provider: string; count: number }>(
      `SELECT COALESCE(provider, 'unknown') AS provider, COUNT(*) AS count FROM jarvis_messages WHERE role = 'assistant' AND created_at LIKE ? GROUP BY provider ORDER BY count DESC`,
      `${month}%`,
    ),
  ]);
  return { thisMonth, lastMonth, days, users, models, replies };
}

/* ---------- monthly budget ---------- */

const BUDGET = "install:ai-budget";
const BUDGET_ALERTED = "ai-budget:alerted";
/** The share of the budget at which administrators are emailed, once each per month. */
export const BUDGET_LEVELS = [0.8, 1] as const;

/** The monthly budget for the shared key in dollars, or null when none is set. */
export const getBudget = async () => {
  const v = Number(await getSetting(BUDGET));
  return v > 0 ? v : null;
};
export async function setBudget(usd: number | null) {
  await (usd ? putSetting(BUDGET, String(usd)) : deleteSetting(BUDGET));
  await deleteSetting(BUDGET_ALERTED); // a new budget is judged afresh, this month included
}

/**
 * The highest budget level this month's spend has reached and nobody was told about yet, or null. `markReported` is
 * called once the email went out, so a level is reported once a month; a new month starts again from zero.
 */
/** Estimated shared-key spend in `at`'s month (UTC), in dollars. */
const monthSpend = async (at: Date) => (await all<{ c: number }>("SELECT COALESCE(SUM(cost_usd), 0) AS c FROM ai_usage WHERE created_at LIKE ?", `${at.toISOString().slice(0, 7)}%`))[0].c;

/**
 * True once this month's spend reaches the budget: the shared key then stops until next month or a higher budget.
 * shortcut: replies already streaming when it's reached still finish, so the bill can go a little over; a reservation
 * per request would close that gap if it ever matters.
 */
export async function budgetReached(at = new Date()) {
  const budget = await getBudget();
  return !!budget && (await monthSpend(at)) >= budget;
}

export async function budgetToReport(at = new Date()): Promise<{ level: number; spent: number; budget: number; markReported: () => Promise<void> } | null> {
  const budget = await getBudget();
  if (!budget) return null;
  const month = at.toISOString().slice(0, 7);
  const spent = await monthSpend(at);
  const level = [...BUDGET_LEVELS].reverse().find((l) => spent >= budget * l);
  if (!level) return null;
  const [doneMonth, doneLevel] = ((await getSetting(BUDGET_ALERTED)) ?? "").split("|");
  if (doneMonth === month && Number(doneLevel) >= level) return null;
  return { level, spent, budget, markReported: () => putSetting(BUDGET_ALERTED, `${month}|${level}`) };
}


/* ---------- message limits ---------- */

const LIMITS = "install:ai-limits";
/** Messages per account on the shared key or the free models. An account's own key has no limit. */
export const DEFAULT_LIMITS = { perMinute: 30, perDay: 500 };
export type MessageLimits = typeof DEFAULT_LIMITS;

export async function getLimits(): Promise<MessageLimits> {
  const saved = JSON.parse((await getSetting(LIMITS)) ?? "{}") as Partial<MessageLimits>;
  return { ...DEFAULT_LIMITS, ...saved };
}
export const setLimits = (limits: MessageLimits) => putSetting(LIMITS, JSON.stringify(limits));
