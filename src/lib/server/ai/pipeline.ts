import "server-only";
import type { Settings } from "@/lib/domain/types";
import { BRAND } from "@/lib/brand";
import { addMessage } from "../repo/jarvis";
import { buildContext } from "./context";
import { contextFingerprint, lookup, normalise, store } from "./cache";
import { fallbackChain, gatewayStream, type GatewayReport, type Target } from "./gateway";
import { checkInput, refusal } from "./guard/input";
import { createMasker } from "./guard/pii";
import { repairNote, SAFE_FALLBACK, streamingMask, validateReply } from "./guard/output";
import { PROMPT_VERSION, systemPrompt } from "./prompt";
import { embedQuery, retrieve, type Hit } from "./rag";
import { resolveActive } from "./registry";
import { promptSamplesOn, saveTrace, type Trace } from "./trace";
import { ProviderError } from "./types";
import { estimateCost } from "./usage";

/**
 * The AI Coach's path from a question to a saved reply, every stage in order:
 *
 *   1. input guard    clean the message, refuse prompt injection and out-of-scope requests without a model
 *   2. PII masking    personal data in the question, history and record becomes placeholders before any model sees it
 *   3. retrieval      the user's records and the help and guide pages that fit the question (rag.ts)
 *   4. prompt         the trader record plus what was found, in the question's language (prompt.ts)
 *   5. cache          the same question against the same records: answer again without a model (cache.ts)
 *   6. gateway        the model call, with timeouts, retries, circuit breaker and fallback (gateway.ts)
 *   7. output checks  the reply is masked, checked and, if it broke a rule, rewritten once or replaced (guard/output.ts)
 *   8. trace          timings, tokens, cost and every decision, for Admin → AI cost (trace.ts)
 *
 * The cache sits after retrieval because a cached answer is only valid for the records it was built from.
 */

export type Send = (event: string, data: unknown) => void;
export interface Message {
  role: "user" | "assistant";
  content: string;
}

export interface PipelineInput {
  userId: number;
  conversationId: number;
  settings: Settings;
  /** The conversation so far, ending with the question. */
  history: Message[];
  focusTradeId: number | null;
  signal: AbortSignal;
  /** Aborted when the user pressed Stop or left, as opposed to a timeout. */
  clientSignal: AbortSignal;
  send: Send;
  /** Overrides the models to try, for evals and tests. */
  chain?: Target[];
}

// A small in-browser model has a short memory (8K tokens) and reads slowly: give it less.
const RECORDS = 8;
const BROWSER_RECORDS = 4;
const BROWSER_TRADES = 10;
const BROWSER_HISTORY = 6;
const SAMPLE_CHARS = 40_000;

/** Every "#123" and "id":123 in the prompt: the trades a reply may cite. */
const tradeIdsIn = (text: string) => new Set([...text.matchAll(/#(\d+)\b|"id":(\d+)/g)].map((m) => Number(m[1] ?? m[2])));
const estimateTokens = (chars: number) => Math.ceil(chars / 4);

export async function runPipeline(input: PipelineInput): Promise<Trace> {
  const t0 = Date.now();
  const { userId, conversationId, settings, send } = input;
  const active = resolveActive(settings);
  const inBrowser = !input.chain && active.provider.id === "browser";
  const trace: Trace = {
    userId, promptVersion: PROMPT_VERSION, provider: null, model: null, outcome: "failed", cache: "skip", guardFlags: [], outputFlags: [],
    retries: 0, fallback: null, chunks: {}, systemChars: 0, recordsChars: 0, historyChars: 0, inputTokens: null, outputTokens: null,
    cacheReadTokens: null, tokensEstimated: false, costUsd: null, savedUsd: null, ms: { total: 0 }, promptSample: null,
  };
  const finish = async (outcome: Trace["outcome"]) => {
    trace.outcome = outcome;
    trace.ms.total = Date.now() - t0;
    await saveTrace(trace);
    return trace;
  };

  // 1. Input guard.
  const question = input.history.at(-1)?.content ?? "";
  const check = checkInput(question);
  trace.guardFlags = check.flags;
  trace.ms.guard = Date.now() - t0;
  const language = check.language ?? "en";
  if (check.verdict !== "ok") {
    const text = refusal(check.verdict, check.language);
    send("meta", { conversationId, provider: "kestrel", model: null, disclosure: [`Nothing. ${BRAND} answered this itself, without an AI model.`] });
    send("delta", { text });
    const saved = await addMessage(conversationId, "assistant", text, "kestrel", null);
    send("done", { messageId: saved.id });
    return finish(check.verdict === "blocked" ? "blocked" : "refused");
  }

  // 2. Personal data out, once, for everything that follows.
  const masker = createMasker();
  const history = [...input.history.slice(0, -1), { role: "user" as const, content: check.text }].map((m) => ({ ...m, content: masker.mask(m.content) }));
  const maskedQuestion = history.at(-1)!.content;

  // 3. Retrieval. A failed search costs the answer its extra records, never the answer itself.
  const tRetrieve = Date.now();
  // Searched tidied (case, spaces, end punctuation), so "Why?" and "why" find the same records and share a cached answer.
  const searchText = normalise(maskedQuestion);
  const vector = await embedQuery(searchText).catch(() => null);
  const hits: Hit[] = await retrieve(userId, searchText, settings.jarvis.sharing, inBrowser ? BROWSER_RECORDS : RECORDS, vector).catch((err) => {
    console.error("[jarvis] retrieval failed", err);
    return [];
  });
  trace.ms.retrieve = Date.now() - tRetrieve;
  for (const h of hits) trace.chunks[h.kind] = (trace.chunks[h.kind] ?? 0) + 1;

  // 4. The prompt, masked as a whole: notes, memories and the record can hold personal data too.
  const context = await buildContext(userId, settings, input.focusTradeId, inBrowser ? BROWSER_TRADES : undefined, hits);
  const system = masker.mask(systemPrompt(context, language));
  trace.systemChars = system.length;
  trace.recordsChars = hits.reduce((n, h) => n + h.text.length, 0);
  trace.historyChars = history.reduce((n, m) => n + m.content.length, 0);
  trace.guardFlags.push(...masker.found().map((k) => `pii_masked:${k}`));
  if (await promptSamplesOn()) trace.promptSample = JSON.stringify({ system, messages: history }).slice(0, SAMPLE_CHARS);

  if (inBrowser) {
    // The browser writes the reply and saves it through POST /api/jarvis/conversations/[id].
    send("meta", { conversationId, provider: "browser", providerLabel: active.provider.label, model: active.model, external: false, disclosure: ["Nothing. The model runs in your browser."], notice: active.fallbackReason ?? null });
    send("prompt", { system, messages: history.slice(-BROWSER_HISTORY) });
    trace.provider = "browser";
    trace.model = active.model;
    return finish("browser");
  }

  // 5. Cache.
  const chain = input.chain ?? fallbackChain(active);
  const first = chain[0];
  const tCache = Date.now();
  const fp = contextFingerprint({ promptVersion: PROMPT_VERSION, model: `${first.provider.id}/${first.model}`, system, history: history.slice(0, -1) });
  const hit = await lookup(userId, maskedQuestion, vector, fp).catch(() => null);
  trace.ms.cache = Date.now() - tCache;
  const meta = (t: Target, notice: string | null, extra: object = {}) =>
    send("meta", { conversationId, provider: t.provider.id, providerLabel: t.provider.label, model: t.model, external: t.provider.status().external, disclosure: context.disclosure, notice, ...extra });
  if (hit) {
    trace.cache = hit.match === "exact" ? "hit_exact" : "hit_semantic";
    trace.provider = first.provider.id;
    trace.model = first.model;
    trace.savedUsd = hit.costUsd;
    meta(first, active.fallbackReason ?? null, { cached: true, disclosure: ["Nothing. You asked this before about the same records, so the earlier answer was reused."] });
    send("delta", { text: hit.answer });
    const saved = await addMessage(conversationId, "assistant", hit.answer, first.provider.id, first.model);
    send("done", { messageId: saved.id });
    return finish("cached");
  }
  trace.cache = "miss";

  // 6. Gateway.
  const report: GatewayReport = { provider: null, model: null, retries: 0, fallback: null, firstTokenMs: null, usage: null };
  const shown = streamingMask();
  let raw = "";
  let saved = false;
  meta(first, active.fallbackReason ?? null);
  try {
    for await (const chunk of gatewayStream(chain, { system, messages: history, context }, input.signal, report, (t, fellBack) => {
      if (fellBack) meta(t, `${first.provider.label} (${first.model}) didn't answer, so ${t.provider.label} (${t.model}) did.`);
    })) {
      raw += chunk;
      const text = shown(chunk);
      if (text) send("delta", { text });
    }
    const tail = shown("", true);
    if (tail) send("delta", { text: tail });
    if (input.signal.aborted) throw new Error("aborted"); // a provider may just end its stream when aborted
  } catch (err) {
    Object.assign(trace, { provider: report.provider, model: report.model, retries: report.retries, fallback: report.fallback });
    trace.ms.firstToken = report.firstTokenMs;
    if (raw.trim()) {
      // Keep whatever arrived, including a reply the user stopped part-way.
      const kept = await addMessage(conversationId, "assistant", `${validateReply(raw, { language, allowedTradeIds: tradeIdsIn(system) }).text}\n\n_(stopped)_`, report.provider ?? first.provider.id, report.model ?? first.model);
      send("done", { messageId: kept.id });
      saved = true;
    }
    tally(trace, report, raw);
    if (input.clientSignal.aborted) return finish("stopped");
    const e = input.signal.aborted
      ? new ProviderError(`The AI Coach took too long to reply, so ${BRAND} stopped waiting. Please try again.`, "timeout", true)
      : err instanceof ProviderError ? err : new ProviderError("Something went wrong generating a reply.", "unavailable");
    send("error", { message: e.message, kind: e.kind });
    return finish(saved ? "stopped" : "failed");
  }
  Object.assign(trace, { provider: report.provider, model: report.model, retries: report.retries, fallback: report.fallback });
  trace.ms.firstToken = report.firstTokenMs;
  tally(trace, report, raw);

  // 7. Output checks, one rewrite, then the safe message.
  const rules = { language, allowedTradeIds: tradeIdsIn(system) };
  let checked = validateReply(raw, rules);
  trace.outputFlags = checked.flags;
  let outcome: Trace["outcome"] = "answered";
  if (checked.problems.length) {
    const used = chain.find((t) => t.provider.id === report.provider && t.model === report.model) ?? first;
    const again: GatewayReport = { provider: null, model: null, retries: 0, fallback: null, firstTokenMs: null, usage: null };
    let rewrite = "";
    try {
      for await (const chunk of gatewayStream([used], { system: `${system}\n\n${repairNote(checked.problems, language)}`, messages: history, context }, input.signal, again)) rewrite += chunk;
    } catch {
      rewrite = "";
    }
    tally(trace, again, rewrite);
    const second = rewrite.trim() ? validateReply(rewrite, rules) : null;
    trace.outputFlags.push(...(second?.flags ?? ["rewrite_failed"]).map((f) => `rewrite:${f}`));
    if (second && !second.problems.length) {
      checked = second;
      outcome = "repaired";
    } else {
      checked = { text: SAFE_FALLBACK, problems: ["unsafe"], flags: [] };
      outcome = "replaced";
    }
  }
  // What the user saw while it streamed was masked the same way; anything else (a citation dropped, a rewrite) replaces it.
  const streamed = createMasker().mask(raw);
  if (checked.text !== streamed) send("replace", { text: checked.text });
  const message = await addMessage(conversationId, "assistant", checked.text, report.provider ?? first.provider.id, report.model ?? first.model);
  send("done", { messageId: message.id });

  // 8. Only a clean first answer is worth keeping for next time.
  if (outcome === "answered" && !trace.guardFlags.some((f) => f.startsWith("injection:")))
    await store(userId, maskedQuestion, vector, fp, `${first.provider.id}/${first.model}`, checked.text, trace.costUsd).catch((err) => console.error("[jarvis] answer not cached", err));
  return finish(outcome);
}

/** Adds one model call's tokens and cost to the trace, estimating from the text when the provider sent no counts. */
function tally(trace: Trace, report: GatewayReport, output: string) {
  const model = report.model ?? trace.model ?? "";
  const usage = report.usage ?? { input: estimateTokens(trace.systemChars + trace.historyChars), output: estimateTokens(output.length), cacheRead: 0 };
  if (!report.usage) trace.tokensEstimated = true;
  if (!report.usage && !output) return;
  trace.inputTokens = (trace.inputTokens ?? 0) + usage.input;
  trace.outputTokens = (trace.outputTokens ?? 0) + usage.output;
  trace.cacheReadTokens = (trace.cacheReadTokens ?? 0) + usage.cacheRead;
  const cost = estimateCost(model, { input_tokens: usage.input, output_tokens: usage.output, cache_read_input_tokens: usage.cacheRead });
  if (cost !== null) trace.costUsd = (trace.costUsd ?? 0) + cost;
}
