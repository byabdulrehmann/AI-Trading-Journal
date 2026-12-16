import "server-only";
import { all, run } from "../db";
import { PROVIDERS, type ActiveModel } from "./registry";
import { ProviderError, type JarvisProvider, type StreamRequest } from "./types";

/**
 * Every model call goes through here, never straight to a provider:
 * - timeouts: one for the first token, one for the whole reply (the caller's signal);
 * - retries: up to 2 with backoff and jitter, for errors that may pass (rate limits, timeouts, outages), and only
 *   before any text reached the user;
 * - a circuit breaker per provider and model, kept in the database so every app process agrees: 5 failures within
 *   a minute open it for 30 seconds, then one request tries again;
 * - a concurrency cap per provider in this process;
 * - a fallback chain: the chosen model, a cheaper model of the same provider, then the other providers this account
 *   has its own key for. A refusal is never sent on to another model.
 */

export interface Target {
  provider: JarvisProvider;
  model: string;
}

export interface GatewayReport {
  provider: string | null;
  model: string | null;
  retries: number;
  /** "provider/model" of the fallback that answered, or null when the first choice did. */
  fallback: string | null;
  firstTokenMs: number | null;
  usage: { input: number; output: number; cacheRead: number } | null;
}

export const FIRST_TOKEN_MS = 20_000;
const MAX_RETRIES = 2;
const BREAKER_FAILURES = 5;
const BREAKER_WINDOW_MS = 60_000;
const BREAKER_OPEN_MS = 30_000;
// shortcut: per process; with many app processes the real ceiling is this times their number. Move to the
// database (like claim()) if a provider starts rate-limiting the site as a whole.
const MAX_CONCURRENT = 16;
const inFlight = new Map<string, number>();

/** A cheaper model of the same family, for when the chosen one keeps failing. */
const CHEAPER: [RegExp, string][] = [
  [/^claude-(fable|mythos|opus)/, "claude-sonnet-5-5"],
  [/^claude-sonnet/, "claude-haiku-5-5"],
];

export function fallbackChain(active: ActiveModel): Target[] {
  const chain: Target[] = [{ provider: active.provider, model: active.model }];
  const cheaper = CHEAPER.find(([re]) => re.test(active.model))?.[1];
  if (cheaper && cheaper !== active.model) chain.push({ provider: active.provider, model: cheaper });
  // Only providers this account has a key for: data never goes somewhere the trader didn't set up.
  for (const p of PROVIDERS)
    if (p !== active.provider && p.id !== "browser" && p.status().configured && p.status().external) chain.push({ provider: p, model: p.defaultModel });
  return chain;
}

const key = (t: Target) => `${t.provider.id}/${t.model}`;

export async function breakerOpen(target: string, at = Date.now()): Promise<boolean> {
  const [row] = await all<{ open_until: number }>("SELECT open_until FROM ai_breaker WHERE target = ?", target);
  return !!row && row.open_until > at;
}

async function breakerFailure(target: string, at = Date.now()) {
  const [row] = await all<{ failures: string }>("SELECT failures FROM ai_breaker WHERE target = ?", target);
  const recent = [...(JSON.parse(row?.failures ?? "[]") as number[]).filter((t) => at - t < BREAKER_WINDOW_MS), at];
  const open = recent.length >= BREAKER_FAILURES;
  await run(
    "INSERT INTO ai_breaker (target, failures, open_until) VALUES (?, ?, ?) ON CONFLICT (target) DO UPDATE SET failures = excluded.failures, open_until = excluded.open_until",
    target, JSON.stringify(open ? [] : recent), open ? at + BREAKER_OPEN_MS : 0,
  );
  if (open) console.warn(`[ai-gateway] circuit open for ${target} for ${BREAKER_OPEN_MS / 1000}s`);
}

const breakerSuccess = (target: string) => run("UPDATE ai_breaker SET failures = '[]', open_until = 0 WHERE target = ? AND (failures <> '[]' OR open_until <> 0)", target);

/** Open circuits right now, for the status page. */
export async function openCircuits(at = Date.now()): Promise<string[]> {
  return (await all<{ target: string }>("SELECT target FROM ai_breaker WHERE open_until > ? ORDER BY target", at)).map((r) => r.target);
}

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });

/** Counts toward the breaker: the provider's health, not the account's own setup (a wrong key, a bad model id). */
const unhealthy = (e: ProviderError) => e.kind === "unavailable" || e.kind === "timeout" || e.kind === "rate_limited";

type Request = Omit<StreamRequest, "model" | "signal" | "onUsage">;

/**
 * Streams the reply from the first target that answers. `onTarget` is called when a target starts answering, so
 * the user can be told which model they got. Throws the last ProviderError when no target answered.
 */
export async function* gatewayStream(
  chain: Target[],
  req: Request,
  signal: AbortSignal,
  report: GatewayReport,
  onTarget?: (t: Target, fallback: boolean) => void,
): AsyncGenerator<string> {
  const started = Date.now();
  let last: ProviderError = new ProviderError("No AI provider is available right now.", "unavailable");
  for (const [i, target] of chain.entries()) {
    const id = key(target);
    if (await breakerOpen(id)) {
      last = new ProviderError(`${target.provider.label} is failing right now, so ${target.model} is paused for a moment.`, "unavailable", true);
      continue;
    }
    if ((inFlight.get(target.provider.id) ?? 0) >= MAX_CONCURRENT) {
      last = new ProviderError(`${target.provider.label} is busy. Try again in a moment.`, "rate_limited", true);
      continue;
    }
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      if (signal.aborted) throw new ProviderError("Stopped.", "timeout");
      if (attempt) {
        report.retries++;
        await wait(400 * 2 ** (attempt - 1) + Math.random() * 250, signal);
      }
      const attemptCtl = new AbortController();
      const firstToken = setTimeout(() => attemptCtl.abort(new Error("first token timeout")), Number(process.env.AI_FIRST_TOKEN_MS) || FIRST_TOKEN_MS);
      let sent = false;
      inFlight.set(target.provider.id, (inFlight.get(target.provider.id) ?? 0) + 1);
      try {
        const stream = target.provider.stream({
          ...req,
          model: target.model,
          signal: AbortSignal.any([signal, attemptCtl.signal]),
          onUsage: (u) => {
            report.usage = { input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_input_tokens ?? 0 };
          },
        });
        for await (const chunk of stream) {
          if (!sent) {
            clearTimeout(firstToken);
            sent = true;
            report.provider = target.provider.id;
            report.model = target.model;
            report.fallback = i ? id : null;
            report.firstTokenMs = Date.now() - started;
            onTarget?.(target, i > 0);
          }
          yield chunk;
        }
        if (attemptCtl.signal.aborted && !sent) throw new ProviderError(`${target.provider.label} didn't start answering in time.`, "timeout", true);
        await breakerSuccess(id);
        return;
      } catch (err) {
        if (signal.aborted) throw err instanceof ProviderError ? err : new ProviderError("Stopped.", "timeout");
        const e = err instanceof ProviderError ? err : attemptCtl.signal.aborted ? new ProviderError(`${target.provider.label} didn't start answering in time.`, "timeout", true) : new ProviderError("Something went wrong generating a reply.", "unavailable", true);
        if (unhealthy(e)) await breakerFailure(id);
        // Text already shown can't be taken back, and a refusal isn't passed to a more willing model.
        if (sent || e.kind === "refused") throw e;
        last = e;
        if (!e.retryable || (await breakerOpen(id))) break;
      } finally {
        clearTimeout(firstToken);
        inFlight.set(target.provider.id, (inFlight.get(target.provider.id) ?? 1) - 1);
      }
    }
  }
  throw last;
}
