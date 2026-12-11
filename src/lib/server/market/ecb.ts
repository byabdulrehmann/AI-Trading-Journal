import "server-only";
import type { DailyClose } from "@/lib/domain/seasonal";
import { all, claim, deleteSetting, getSetting, putSetting, run, tx } from "../db";

/**
 * The European Central Bank's daily euro reference rates, through Frankfurter's free API (its v1 serves the ECB's
 * rates only). The ECB allows reuse with the ECB cited as the source; they're published for information, not for
 * transactions. Shared by every account, fetched at most daily. Only used for a currency pair when the user's own
 * broker hasn't sent its prices. No metals or indices: the ECB publishes neither.
 */

const API = "https://api.frankfurter.dev/v1";
const CURRENCIES = ["USD", "GBP", "JPY", "CHF", "CAD", "AUD", "NZD"];
const YEARS = 11;
const DAY = 86_400;
const ERROR = "ecb:error";
export const ECB_SOURCE = "the European Central Bank's daily reference rates";

const g = globalThis as unknown as { __appEcbRun?: Promise<void> | null };

const leg = (c: string) => `ecb:${c}`;
const toDate = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);

/** Fetches the rates since the newest one saved (11 years the first time), at most daily. Never throws. */
export async function refreshEcb(): Promise<void> {
  if (g.__appEcbRun) return g.__appEcbRun;
  if (!(await claim("ecb", DAY * 1000))) return;
  g.__appEcbRun = (async () => {
    try {
      const newest = await all<{ time: number }>("SELECT MAX(time) AS time FROM price_bars WHERE symbol = ? AND timeframe = 'D1'", leg("USD"));
      const from = newest[0]?.time ? toDate(Number(newest[0].time) + DAY) : toDate(Date.now() / 1000 - YEARS * 365 * DAY);
      const res = await fetch(`${API}/${from}..?base=EUR&symbols=${CURRENCIES.join(",")}`, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`The rates service answered ${res.status}.`);
      const data = (await res.json()) as { rates?: unknown };
      if (!data.rates || typeof data.rates !== "object") throw new Error("The rates service sent something unexpected.");
      const rows = Object.entries(data.rates as Record<string, Record<string, unknown>>).flatMap(([date, byCurrency]) => {
        const t = Date.parse(`${date}T00:00:00Z`) / 1000;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(t)) return [];
        return CURRENCIES.flatMap((c) => {
          const v = Number(byCurrency?.[c]);
          return v > 0 && Number.isFinite(v) ? [[leg(c), t, v] as const] : [];
        });
      });
      await tx(async () => {
        for (let i = 0; i < rows.length; i += 400) {
          const chunk = rows.slice(i, i + 400);
          await run(
            `INSERT INTO price_bars (symbol, timeframe, time, open, high, low, close) VALUES ${chunk.map(() => "(?, 'D1', ?, ?, ?, ?, ?)").join(", ")} ON CONFLICT (symbol, timeframe, time) DO NOTHING`,
            ...chunk.flatMap(([s, t, v]) => [s, t, v, v, v, v]),
          );
        }
      });
      await deleteSetting(ERROR);
    } catch (err) {
      // Saved rates stay; try again in an hour.
      await putSetting(ERROR, err instanceof Error ? err.message : "Couldn't read the ECB rates.");
      await run("UPDATE settings SET value = ? WHERE key = 'claim:ecb'", String(Date.now() - DAY * 1000 + 3_600_000));
    } finally {
      g.__appEcbRun = null;
    }
  })();
  return g.__appEcbRun;
}

/** Daily closes for currency pairs, from the saved euro rates: EURUSD is the USD rate, USDJPY is JPY ÷ USD. */
export async function ecbCloses(pairs: string[]): Promise<Map<string, DailyClose[]>> {
  const rows = await all<{ symbol: string; time: number; close: number }>("SELECT symbol, time, close FROM price_bars WHERE timeframe = 'D1' AND symbol LIKE 'ecb:%' ORDER BY time");
  const byDay = new Map<number, Record<string, number>>();
  for (const r of rows) {
    const t = Number(r.time);
    if (!byDay.has(t)) byDay.set(t, { EUR: 1 });
    byDay.get(t)![r.symbol.slice(4)] = r.close;
  }
  const out = new Map<string, DailyClose[]>();
  for (const pair of pairs) {
    const [base, quote] = [pair.slice(0, 3), pair.slice(3)];
    const closes = [...byDay].flatMap(([t, r]) => (r[base] && r[quote] ? [{ t, c: r[quote] / r[base] }] : []));
    if (closes.length) out.set(pair, closes);
  }
  return out;
}

export const ecbError = () => getSetting(ERROR);
