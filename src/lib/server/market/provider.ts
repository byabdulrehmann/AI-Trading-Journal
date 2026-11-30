import "server-only";
import type { Bar, Timeframe } from "@/lib/domain/bars";
import type { EventData } from "@/lib/domain/econ";
import { fmp } from "./fmp";
import { fakeMarketData } from "./fake";

/**
 * The market-data seam: candles for charts, replay, backtests and seasonality, and the economic calendar. One server
 * key serves every account. The vendor is a setting (MARKET_DATA_PROVIDER); everything else talks to this interface.
 */
export interface MarketData {
  /** Shown wherever its data is, as in "Prices from …". */
  name: string;
  /** Candles in [from, to], UTC epoch seconds, oldest first. `symbol` is a plain market name such as EURUSD. */
  bars(symbol: string, tf: Timeframe, from: number, to: number): Promise<Bar[]>;
  /** Releases between two ISO instants. */
  calendar(from: string, to: string): Promise<EventData[]>;
}

/** A failure to show the user: the message is safe to display and never contains the key. */
export class MarketDataError extends Error {}

/** The configured provider, or null when this site has none. */
export function marketData(): MarketData | null {
  // Made-up prices for the e2e suite only; checkMarketDataConfig keeps them out of a real deployment.
  if (process.env.APP_FAKE_MARKET_DATA === "1") return fakeMarketData;
  const key = process.env.MARKET_DATA_API_KEY;
  if (!key) return null;
  const vendor = process.env.MARKET_DATA_PROVIDER || "fmp";
  if (vendor === "fmp") return fmp(key);
  throw new Error(`Unknown MARKET_DATA_PROVIDER "${vendor}".`);
}

/** Checked at startup in production: fake prices only ever run inside the test harness (which also has an outbox). */
export function checkMarketDataConfig() {
  if (process.env.NODE_ENV !== "production") return;
  if (process.env.APP_FAKE_MARKET_DATA === "1" && !process.env.APP_OUTBOX_DIR) throw new Error("APP_FAKE_MARKET_DATA is for tests only.");
  marketData();
}
