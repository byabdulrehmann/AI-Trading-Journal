import "server-only";
import type { DailyClose } from "@/lib/domain/seasonal";
import { contextMarket } from "@/lib/domain/context-markets";
import { all, run } from "../db";

/** Daily bars from one user's broker, as their MetaTrader connector sends them: [time, open, high, low, close]. */
export type BrokerBars = { symbol: string; rates: [number, number, number, number, number][] };

const EARLIEST = Date.UTC(1990, 0, 1) / 1000;
const ROWS_PER_INSERT = 400;

const sane = ([t, o, h, l, c]: BrokerBars["rates"][number], latest: number) =>
  t >= EARLIEST && t <= latest && o > 0 && c > 0 && l > 0 && h >= Math.max(o, c, l) && l <= Math.min(o, c);

/**
 * Saves the bars for the Market page's markets, for this user only. Unknown symbols and impossible bars are skipped
 * rather than failing the connector's report. Returns how many bars were kept. Runs inside the ingest transaction.
 */
export async function storeBrokerBars(userId: number, sets: BrokerBars[], nowSeconds = Date.now() / 1000): Promise<number> {
  const latest = nowSeconds + 3 * 86_400; // a broker's clock can run ahead of UTC
  let kept = 0;
  for (const set of sets) {
    const market = contextMarket(set.symbol);
    if (!market) continue;
    const rows = set.rates.filter((r) => sane(r, latest));
    for (let i = 0; i < rows.length; i += ROWS_PER_INSERT) {
      const chunk = rows.slice(i, i + ROWS_PER_INSERT);
      await run(
        `INSERT INTO user_price_bars (user_id, symbol, time, open, high, low, close) VALUES ${chunk.map(() => "(?, ?, ?, ?, ?, ?, ?)").join(", ")}
         ON CONFLICT (user_id, symbol, time) DO UPDATE SET open = excluded.open, high = excluded.high, low = excluded.low, close = excluded.close`,
        ...chunk.flatMap(([t, o, h, l, c]) => [userId, market, t, o, h, l, c]),
      );
    }
    kept += rows.length;
  }
  return kept;
}

/** This user's daily closes per market, oldest first. Only markets with bars appear. */
export async function brokerCloses(userId: number, markets: string[]): Promise<Map<string, DailyClose[]>> {
  const rows = await all<{ symbol: string; time: number; close: number }>(
    `SELECT symbol, time, close FROM user_price_bars WHERE user_id = ? AND symbol IN (${markets.map(() => "?").join(", ")}) ORDER BY symbol, time`,
    userId, ...markets,
  );
  const out = new Map<string, DailyClose[]>();
  for (const r of rows) {
    if (!out.has(r.symbol)) out.set(r.symbol, []);
    out.get(r.symbol)!.push({ t: Number(r.time), c: r.close });
  }
  return out;
}
