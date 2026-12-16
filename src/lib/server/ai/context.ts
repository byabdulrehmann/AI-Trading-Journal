import "server-only";
import { computeMetrics, reportingCurrencies, tradesInCurrency, type Metrics } from "@/lib/domain/metrics";
import { detectPatterns, type PatternFinding } from "@/lib/domain/patterns";
import type { Memory, Settings, Trade } from "@/lib/domain/types";
import { getTrade, listAccounts, listTrades } from "../repo/journal";
import { listMemories } from "../repo/jarvis";
import { positioning, type Positioning } from "../market/cot";
import type { Hit } from "./rag";

/**
 * Builds the minimum context Jarvis needs, limited by the user's sharing
 * setting. The same object drives the demo provider and the prompt for
 * external providers, and `disclosure` tells the user exactly what was sent.
 */
export interface ContextTrade {
  id: number;
  symbol: string;
  currency: string;
  side: string;
  openedAt: string;
  closedAt: string | null;
  pnl: number | null;
  r: number | null;
  plannedR: number | null;
  setup: string;
  emotionBefore: string | null;
  emotionAfter: string | null;
  followedPlan: boolean | null;
  grade: string | null;
  planNotes?: string;
  notes?: string;
}

export interface JarvisContext {
  coachingStyle: Settings["jarvis"]["coachingStyle"];
  displayName: string;
  currency: string;
  /** Other currencies with trades, left out of the metrics and patterns because they can't be added together. */
  otherCurrencies: string[];
  metrics: Omit<Metrics, "bestTrade" | "worstTrade"> & {
    bestTradeId: number | null;
    worstTradeId: number | null;
    /** "EURUSD, pnl -134": so a model doesn't guess the figures of a trade outside recent_trades. */
    bestTradeSummary: string | null;
    worstTradeSummary: string | null;
  };
  patterns: PatternFinding[];
  recentTrades: ContextTrade[];
  focusTrade: ContextTrade | null;
  /** Records the search found for this question: trades, and (with notes shared) journal days, notebook pages and playbooks. */
  retrievedTrades: ContextTrade[];
  retrievedRecords: { source: string; text: string }[];
  memories: Pick<Memory, "id" | "kind" | "content">[];
  totalTrades: number;
  /** Public CFTC data, the same for everyone. */
  positioning: Pick<Positioning, "asOf" | "assets" | "pairs" | "surprises"> & { macro: Positioning["macro"]["currencies"]; prices: Positioning["prices"]["pairs"] };
  disclosure: string[];
}

const RECENT_LIMIT = 25;
const RECORD_CHARS = 700;

function toContextTrade(t: Trade, currency: string, withNotes: boolean): ContextTrade {
  return {
    id: t.id,
    symbol: t.symbol,
    currency,
    side: t.side,
    openedAt: t.openedAt,
    closedAt: t.closedAt,
    pnl: t.pnl,
    r: t.rMultiple,
    plannedR: t.plannedR,
    setup: t.setup,
    emotionBefore: t.emotionBefore,
    emotionAfter: t.emotionAfter,
    followedPlan: t.followedPlan,
    grade: t.grade,
    ...(withNotes ? { planNotes: t.planNotes, notes: t.notes } : {}),
  };
}

/** recentLimit: a small in-browser model gets fewer trades, so the instructions fit and it starts answering sooner. */
export async function buildContext(userId: number, settings: Settings, focusTradeId?: number | null, recentLimit = RECENT_LIMIT, retrieved: Hit[] = []): Promise<JarvisContext> {
  const { sharing, memoryEnabled, behaviouralInsights, coachingStyle } = settings.jarvis;
  const accounts = await listAccounts(userId);
  const trades = await listTrades(userId);
  const { currencies, primary } = reportingCurrencies(accounts, trades);
  const currency = primary ?? settings.baseCurrency;
  const reported = tradesInCurrency(trades, accounts, currency);
  const otherCurrencies = currencies.filter((c) => c !== currency);
  const currencyOf = (t: Trade) => accounts.find((a) => a.id === t.accountId)?.currency ?? currency;
  const { bestTrade, worstTrade, ...metrics } = computeMetrics(reported, settings.timeZone || "UTC");
  const withTrades = sharing !== "metrics";
  const withNotes = sharing === "trades_with_notes";
  const patterns = behaviouralInsights
    ? detectPatterns(reported, settings.timeZone || "UTC").filter((p) => !settings.dismissedPatterns.includes(p.id))
    : [];
  const memories = memoryEnabled ? (await listMemories(userId, true)).map(({ id, kind, content }) => ({ id, kind, content })) : [];
  const market = await positioning(userId);
  const focus = focusTradeId ? await getTrade(userId, focusTradeId) : null;
  // retrieve() already honours the sharing level; trades are re-read so their figures match the journal.
  const tradeIds = [...new Set(retrieved.filter((h) => h.kind === "trade" || h.kind === "trade_note").map((h) => Number(h.ref)))].filter((id) => id !== focus?.id);
  const retrievedTrades = withTrades ? (await Promise.all(tradeIds.map((id) => getTrade(userId, id)))).flatMap((t) => (t ? [t] : [])).map((t) => toContextTrade(t, currencyOf(t), withNotes)) : [];
  const SOURCE = { journal: "journal day", note: "notebook page", playbook: "playbook" } as const;
  const retrievedRecords = [
    ...(withNotes ? retrieved.flatMap((h) => (h.kind === "journal" || h.kind === "note" || h.kind === "playbook" ? [{ source: `${SOURCE[h.kind]} ${h.ref}`, text: h.text.slice(0, RECORD_CHARS) }] : [])) : []),
    // The app's help and the owner's guides hold no one's personal data, so they come whatever the sharing setting.
    ...retrieved.flatMap((h) => (h.kind === "help" || h.kind === "kb" ? [{ source: `${h.kind === "help" ? "help page" : "guide"} "${h.text.split("\n")[0]}"`, text: h.text.slice(h.text.indexOf("\n") + 1, RECORD_CHARS) }] : [])),
  ];

  const ownRecords = retrievedRecords.filter((r) => !/^(help page|guide) /.test(r.source)).length;
  const disclosure = [
    `Summary metrics (counts, P&L totals, win rate, R statistics)${otherCurrencies.length ? ` for your ${currency} accounts only` : ""}`,
    behaviouralInsights ? `${patterns.length} detected pattern(s) with their evidence trade ids` : "No behavioural patterns (turned off)",
    withTrades
      ? `Up to ${recentLimit} recent trades: symbol, currency, side, times, P&L, R, setup, emotions, plan flag, grade${withNotes ? ", and your written notes" : " (no written notes)"}`
      : "No individual trades (sharing set to metrics only)",
    memoryEnabled ? `${memories.length} active memory item(s)` : "No memories (memory turned off)",
    focus ? `The trade you asked about (#${focus.id})` : null,
    retrievedTrades.length + ownRecords
      ? `${retrievedTrades.length + ownRecords} of your records found for this question (${[retrievedTrades.length && "trades", ownRecords && "journal days, notebook pages or playbooks"].filter(Boolean).join(", ")}), searched within your own journal`
      : null,
    retrievedRecords.length - ownRecords ? `${retrievedRecords.length - ownRecords} of the app's help or guide pages` : null,
    "Your coaching style preference and display name",
    "Public CFTC positioning and FRED macro scores, surprise scores from your economic calendar, and seasonality and trend from your MT5 daily prices",
  ].filter((x): x is string => x !== null);

  return {
    coachingStyle,
    displayName: settings.displayName,
    currency,
    otherCurrencies,
    metrics: {
      ...metrics,
      bestTradeId: bestTrade?.id ?? null,
      worstTradeId: worstTrade?.id ?? null,
      bestTradeSummary: withTrades && bestTrade ? `${bestTrade.symbol}, pnl ${bestTrade.pnl}` : null,
      worstTradeSummary: withTrades && worstTrade ? `${worstTrade.symbol}, pnl ${worstTrade.pnl}` : null,
    },
    patterns,
    recentTrades: withTrades ? trades.slice(0, recentLimit).map((t) => toContextTrade(t, currencyOf(t), withNotes)) : [],
    focusTrade: focus ? toContextTrade(focus, currencyOf(focus), withNotes) : null,
    retrievedTrades,
    retrievedRecords,
    memories,
    totalTrades: reported.length,
    positioning: { asOf: market.asOf, assets: market.assets, pairs: market.pairs, macro: market.macro.currencies, surprises: market.surprises.filter((s) => s.score !== null), prices: market.prices.pairs },
    disclosure,
  };
}
