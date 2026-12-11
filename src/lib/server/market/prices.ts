import "server-only";
import { seasonality, trend, type DailyClose, type Seasonality, type Trend } from "@/lib/domain/seasonal";
import { priceBars } from "./bars";
import { marketData } from "./provider";
import { brokerCloses } from "./user-bars";
import { ECB_SOURCE, ecbCloses, ecbError } from "./ecb";

/**
 * Daily closes per market: from the user's own broker (user-bars.ts) or, failing that, from the market-data provider: the last price and change, a month of closes, and seasonality
 * and trend. The same for every account, so it's read once a day per server, in the background: the page shows what's
 * ready and asks again.
 */

const YEARS = 11;
const DAY = 86_400;
const RECENT = 30;

export interface PairPrices {
  symbol: string;
  /** The newest daily close, and its change from the one before, in percent. */
  last: number;
  changePct: number | null;
  /** The last 30 daily closes, oldest first. */
  recent: number[];
  seasonality: Seasonality | null;
  trend: Trend;
  /** The newest daily close used, seconds. */
  asOf: number;
}

export interface Prices {
  /** "reading": daily bars are being fetched now; ask again shortly. */
  status: "none" | "reading" | "ready";
  /** Where the prices come from, shown with them. Null when the site has no market data. */
  source: string | null;
  pairs: PairPrices[];
  /** Why some or all pairs have no prices. */
  notice: string | null;
}

type State = { day: number; checked: number; complete: boolean; running: Promise<void> | null; closes: Map<string, DailyClose[]>; notice: string | null };
const g = globalThis as unknown as { __appPrices?: State };
const today = () => Math.floor(Date.now() / 1000 / DAY);
const RETRY_MS = 15 * 60_000;

/** Starts reading daily closes for these pairs: once a day, or again after 15 minutes if some were missing. Never throws. */
export function refreshPrices(pairs: string[]): void {
  const state = g.__appPrices;
  if (!marketData()) return;
  if (state && (state.running || (state.day === today() && (state.complete || Date.now() - state.checked < RETRY_MS)))) return;
  const next: State = { day: today(), checked: Date.now(), complete: false, running: null, closes: state?.closes ?? new Map(), notice: null };
  g.__appPrices = next;
  next.running = (async () => {
    // Up to yesterday's bar: finished, so the stored bars answer every later ask that day, even after a restart.
    const to = (today() - 1) * DAY;
    const from = to - YEARS * 365 * DAY;
    const missing: string[] = [];
    for (const pair of pairs) {
      const res = await priceBars(pair, "D1", from, to);
      if (res.ok) next.closes.set(pair, res.bars.map((b) => ({ t: b.t, c: b.c })));
      else {
        missing.push(pair);
        next.notice = res.reason;
      }
    }
    if (missing.length && missing.length < pairs.length) next.notice = `No daily prices for ${missing.join(", ")}. ${next.notice ?? ""}`.trim();
    next.complete = missing.length === 0;
    next.running = null;
  })().catch(() => {
    next.notice = "Couldn't read daily prices just now.";
    next.running = null;
  });
}

const BROKER = "your broker, through MetaTrader";
const CONNECT = "Connect MetaTrader under Accounts to see seasonality and trend for gold, silver and the pairs you trade: the connector sends your broker's daily prices.";

/**
 * Seasonality and trend per market, in the order asked for. This user's own broker bars come first (they are this
 * user's only); then the site's market-data provider, if it has one; then the ECB's daily rates, for currency pairs.
 */
export async function prices(userId: number, order: string[]): Promise<Prices> {
  const provider = marketData();
  const state = provider ? g.__appPrices : undefined;
  const [own, ecb] = await Promise.all([brokerCloses(userId, order), ecbCloses(order)]);
  const used = new Set<string>();
  const now = new Date();
  const pairs = order.flatMap((symbol) => {
    const [closes, from] = own.has(symbol) ? [own.get(symbol), BROKER] : state?.closes.has(symbol) ? [state.closes.get(symbol), provider!.name] : [ecb.get(symbol), ECB_SOURCE];
    const last = closes?.at(-1);
    if (!closes || !last) return [];
    used.add(from);
    const before = closes.at(-2)?.c;
    return [{
      symbol,
      last: last.c,
      changePct: before ? ((last.c - before) / before) * 100 : null,
      recent: closes.slice(-RECENT).map((c) => c.c),
      seasonality: seasonality(closes, now),
      trend: trend(closes),
      asOf: last.t,
    }];
  });
  const source = used.size ? [...used].join(", and ") : null;
  const missing = pairs.length < order.length ? (own.size ? "Markets your broker doesn't send have no prices." : CONNECT) : null;
  const reading = provider && (!state || state.running);
  return { status: reading ? "reading" : pairs.length ? "ready" : "none", source, pairs, notice: (provider && state?.notice) || missing || (pairs.length ? null : await ecbError()) };
}
