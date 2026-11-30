import "server-only";
import { TIMEFRAME_SECONDS } from "@/lib/domain/bars";
import type { MarketData } from "./provider";

/**
 * Made-up prices for the e2e suite (APP_FAKE_MARKET_DATA=1), so charts, replay and backtests can be tested without a
 * vendor. Never real: the name says so wherever it is shown, and production refuses it outside the test harness.
 * The same instant always gives the same price, so any range is consistent with any other.
 */
const BASE: Record<string, number> = { XAUUSD: 2400, USDJPY: 150, EURJPY: 162, GBPJPY: 190, AUDJPY: 98, GBPUSD: 1.27, USDCHF: 0.88, USDCAD: 1.36, AUDUSD: 0.66, NZDUSD: 0.6, EURGBP: 0.85 };
const TAU = 2 * Math.PI;

function price(symbol: string, t: number): number {
  const base = BASE[symbol] ?? 1.1;
  return base * (1 + 0.004 * Math.sin((t / 86_400) * (TAU / 5)) + 0.0015 * Math.sin(t / 3_600) + 0.0006 * Math.sin(t / 617));
}

/** Quoted like the real thing: gold to cents, yen pairs to 3 places, the rest to 5. */
const quote = (base: number, v: number) => {
  const dp = base > 500 ? 2 : base > 50 ? 3 : 5;
  return Math.round(v * 10 ** dp) / 10 ** dp;
};

export const fakeMarketData: MarketData = {
  name: "Test prices (not real market data)",
  async bars(symbol, tf, from, to) {
    const step = TIMEFRAME_SECONDS[tf];
    const bars = [];
    for (let t = Math.floor(from / step) * step; t <= to; t += step) {
      const base = BASE[symbol] ?? 1.1;
      const o = quote(base, price(symbol, t));
      const c = quote(base, price(symbol, t + step));
      bars.push({ t, o, h: quote(base, Math.max(o, c) * 1.0003), l: quote(base, Math.min(o, c) * 0.9997), c });
    }
    return bars;
  },
  async calendar() {
    return [];
  },
};
