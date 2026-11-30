import "server-only";
import { TIMEFRAME_SECONDS, type Bar, type Timeframe } from "@/lib/domain/bars";
import { marketSymbol } from "@/lib/domain/engine/instruments";
import { all, one, run, tx } from "../db";
import { MarketDataError, marketData } from "./provider";

export type BarsAnswer = { ok: true; bars: Bar[]; source: string } | { ok: false; reason: string };

const readStored = async (symbol: string, tf: Timeframe, from: number, to: number): Promise<Bar[]> =>
  (await all<{ time: number; open: number; high: number; low: number; close: number }>(
    "SELECT time, open, high, low, close FROM price_bars WHERE symbol = ? AND timeframe = ? AND time >= ? AND time <= ? ORDER BY time", symbol, tf, from, to,
  )).map((r) => ({ t: r.time, o: r.open, h: r.high, l: r.low, c: r.close }));

/** A fetch covers a range only for bars already finished when it ran, so the latest ones are asked for again. */
const alreadyFetched = async (symbol: string, tf: Timeframe, from: number, to: number) =>
  !!(await one("SELECT 1 FROM price_fetches WHERE symbol = ? AND timeframe = ? AND from_time <= ? AND to_time >= ?", symbol, tf, from, to));

/**
 * Candles for a broker's symbol over a range, from what's stored or from the market-data provider. Shared by every
 * account: prices are the market's, not one broker's, so a broker's own quotes may differ slightly. Nothing is ever
 * invented: no provider, or no data for the symbol, is an answer with the reason.
 */
export async function priceBars(brokerSymbol: string, tf: Timeframe, from: number, to: number, nowSeconds = Date.now() / 1000): Promise<BarsAnswer> {
  const provider = marketData();
  if (!provider) return { ok: false, reason: "No price data: market data isn't set up on this site yet." };
  const symbol = marketSymbol(brokerSymbol);
  if (!symbol) return { ok: false, reason: `No price data for ${brokerSymbol}: only currency pairs, gold and silver have prices here.` };
  const noHistory = `${provider.name} has no ${symbol} prices for that time.`;

  if (!(await alreadyFetched(symbol, tf, from, to))) {
    let bars: Bar[];
    try {
      bars = await provider.bars(symbol, tf, from, to);
    } catch (err) {
      return { ok: false, reason: err instanceof MarketDataError ? err.message : `Couldn't read prices from ${provider.name} just now.` };
    }
    await tx(async () => {
      // 500 rows a statement: years of daily bars arrive at once, and one statement per row would hold the database.
      for (let i = 0; i < bars.length; i += 500) {
        const chunk = bars.slice(i, i + 500);
        await run(
          `INSERT INTO price_bars (symbol, timeframe, time, open, high, low, close) VALUES ${chunk.map(() => "(?, ?, ?, ?, ?, ?, ?)").join(", ")}
           ON CONFLICT (symbol, timeframe, time) DO UPDATE SET open = excluded.open, high = excluded.high, low = excluded.low, close = excluded.close`,
          ...chunk.flatMap((b) => [symbol, tf, b.t, b.o, b.h, b.l, b.c]),
        );
      }
      // Finished bars only count as fetched: a bar still forming will change.
      const complete = Math.min(to, Math.floor(nowSeconds) - TIMEFRAME_SECONDS[tf]);
      if (complete > from) await run("INSERT INTO price_fetches (symbol, timeframe, from_time, to_time) VALUES (?, ?, ?, ?)", symbol, tf, from, complete);
    });
  }
  const stored = await readStored(symbol, tf, from, to);
  return stored.length ? { ok: true, bars: stored, source: provider.name } : { ok: false, reason: noHistory };
}
