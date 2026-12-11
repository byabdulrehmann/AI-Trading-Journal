import "server-only";
import { RANGE_WEEKS, scoreAsset, scoreMarket, scorePair, type AssetPositioning, type CotWeek, type PairPositioning } from "@/lib/domain/positioning";
import { all, claim, deleteSetting, getSetting, one, putSetting, run, tx } from "../db";
import { macro as readMacro, type Macro } from "./fred";
import { scoreSurprises, surpriseSince, type CurrencySurprise } from "@/lib/domain/surprise";
import { listEvents } from "../news";
import { prices as readPrices, type Prices } from "./prices";
import { saveScores, scoreHistory, type ScorePoint } from "./score-history";
import { topSetups, type Setup } from "@/lib/domain/setups";

/** The CFTC's public Legacy futures-only report (Socrata). Free, no key, and nothing about the user is sent. */
const ENDPOINT = "https://publicreporting.cftc.gov/resource/6dca-aqww.json";

export const ASSETS = [
  { key: "XAU", code: "088691", name: "Gold" },
  { key: "USD", code: "098662", name: "US dollar index" },
  { key: "EUR", code: "099741", name: "Euro" },
  { key: "GBP", code: "096742", name: "British pound" },
  { key: "JPY", code: "097741", name: "Japanese yen" },
  { key: "CHF", code: "092741", name: "Swiss franc" },
  { key: "CAD", code: "090741", name: "Canadian dollar" },
  { key: "AUD", code: "232741", name: "Australian dollar" },
  { key: "NZD", code: "112741", name: "New Zealand dollar" },
  { key: "XAG", code: "084691", name: "Silver" },
  { key: "WTI", code: "067651", name: "WTI crude oil" },
  { key: "US500", code: "13874A", name: "S&P 500 (E-mini)" },
  { key: "US100", code: "209742", name: "Nasdaq 100 (E-mini)" },
  { key: "US30", code: "124603", name: "Dow Jones (E-mini)" },
  { key: "BTC", code: "133741", name: "Bitcoin (CME)" },
] as const;

// Gold first: it leads every Market context table.
export const PAIRS = ["XAUUSD", "XAGUSD", "EURUSD", "GBPUSD", "USDJPY", "USDCHF", "USDCAD", "AUDUSD", "NZDUSD", "EURGBP", "EURJPY", "GBPJPY", "AUDJPY"];
/** Markets priced on their own, scored on positioning, seasonality and trend (scoreMarket). */
export const MARKETS = ["WTI", "US500", "US100", "US30", "BTC"];
const DAY = 86_400_000;
// Each Friday's report is as of the Tuesday before, so the next one is due 10 days after the newest date.
const STALE_AFTER = 11 * DAY;
const RETRY_AFTER = 3_600_000;

export interface Positioning {
  asOf: string | null;
  assets: AssetPositioning[];
  pairs: PairPositioning[];
  macro: Macro;
  /** From this user's economic calendar. */
  surprises: CurrencySurprise[];
  /** Prices, seasonality and trend from the market-data provider's daily closes. */
  prices: Prices;
  /** The strongest scores whose parts mostly agree. */
  setups: Setup[];
  /** Each market's saved daily score, last 180 days, oldest first. */
  history: Record<string, ScorePoint[]>;
  /** Set when the CFTC couldn't be reached; what's shown is the last report saved. */
  notice: string | null;
}

// The attempt and its error are shared by every server (claim, settings); only this server's own fetch in flight is here.
const g = globalThis as unknown as { __appCotRun?: Promise<void> | null };
const ERROR = "cot:error";

const newest = async () => ((await one("SELECT MAX(report_date) AS d FROM cot_reports")) as { d: string | null }).d;

const count = (v: unknown) => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
};

/** Fetches what's missing, at most once an hour. Never throws: a failure leaves the saved reports in place. */
export async function refreshCot(): Promise<void> {
  const last = await newest();
  if (last && Date.now() - Date.parse(last) < STALE_AFTER) return;
  if (g.__appCotRun) return g.__appCotRun;
  if (!(await claim("cot", RETRY_AFTER))) return;
  g.__appCotRun = (async () => {
    try {
      const since = last ?? new Date(Date.now() - (RANGE_WEEKS + 2) * 7 * DAY).toISOString().slice(0, 10);
      const url = new URL(ENDPOINT);
      url.searchParams.set("$select", "cftc_contract_market_code,report_date_as_yyyy_mm_dd,noncomm_positions_long_all,noncomm_positions_short_all,open_interest_all");
      url.searchParams.set("$where", `report_date_as_yyyy_mm_dd >= '${since}' AND cftc_contract_market_code in(${ASSETS.map((a) => `'${a.code}'`).join(",")})`);
      url.searchParams.set("$limit", "10000");
      const res = await fetch(url, { signal: AbortSignal.timeout(20_000), headers: { accept: "application/json" } });
      if (!res.ok) throw new Error(`The CFTC answered ${res.status}.`);
      const rows: unknown = await res.json();
      if (!Array.isArray(rows)) throw new Error("The CFTC sent something unexpected.");
      const codes = new Set<string>(ASSETS.map((a) => a.code));
      const put = `INSERT INTO cot_reports (code, report_date, long, short, open_interest) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (code, report_date) DO UPDATE SET long = excluded.long, short = excluded.short, open_interest = excluded.open_interest`;
      await tx(async () => {
        for (const r of rows as Record<string, unknown>[]) {
          const date = String(r.report_date_as_yyyy_mm_dd ?? "").slice(0, 10);
          const [long, short, oi] = [count(r.noncomm_positions_long_all), count(r.noncomm_positions_short_all), count(r.open_interest_all)];
          if (!codes.has(String(r.cftc_contract_market_code)) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || long === null || short === null || oi === null) continue;
          await run(put, String(r.cftc_contract_market_code), date, long, short, oi);
        }
      });
      await deleteSetting(ERROR);
    } catch (err) {
      await putSetting(ERROR, err instanceof Error && err.name !== "TimeoutError" ? err.message : "The CFTC didn't answer in time.").catch(() => {});
    } finally {
      g.__appCotRun = null;
    }
  })();
  return g.__appCotRun;
}

const CURRENCIES = ["USD", "EUR", "GBP", "JPY", "CHF", "CAD", "AUD", "NZD"];

/** The scorecard from the saved reports and this user's calendar. Reads only the database. */
export async function positioning(userId: number): Promise<Positioning> {
  const rows = (await all("SELECT code, report_date, long, short, open_interest FROM cot_reports ORDER BY report_date")) as {
    code: string; report_date: string; long: number; short: number; open_interest: number;
  }[];
  const byCode = new Map<string, CotWeek[]>();
  for (const r of rows) {
    if (!byCode.has(r.code)) byCode.set(r.code, []);
    byCode.get(r.code)!.push({ date: r.report_date, long: r.long, short: r.short, openInterest: r.open_interest });
  }
  const assets = ASSETS.map((a) => scoreAsset(a.key, a.name, byCode.get(a.code) ?? [])).filter((a): a is AssetPositioning => a !== null);
  const find = (k: string) => assets.find((a) => a.key === k);
  const macro = await readMacro();
  const macroOf = (k: string) => macro.currencies.find((c) => c.key === k)?.score ?? null;
  const now = Date.now();
  const surprises = scoreSurprises(await listEvents(userId, new Date(surpriseSince(now)).toISOString()), CURRENCIES, now);
  const surpriseOf = (k: string) => surprises.find((c) => c.key === k)?.score ?? null;
  const prices = await readPrices(userId, [...PAIRS, ...MARKETS]);
  const pricesOf = (p: string) => {
    const found = prices.pairs.find((x) => x.symbol === p);
    return { seasonal: found?.seasonality?.score ?? null, trend: found?.trend.score ?? null };
  };
  const pairs = PAIRS.flatMap((p) => {
    const base = find(p.slice(0, 3));
    const quote = find(p.slice(3));
    return base && quote ? [scorePair(base, quote, [macroOf(base.key), macroOf(quote.key)], [surpriseOf(base.key), surpriseOf(quote.key)], pricesOf(p))] : [];
  }).concat(MARKETS.flatMap((m) => {
    const asset = find(m);
    return asset ? [scoreMarket(asset, pricesOf(m))] : [];
  }));
  await saveScores(userId, pairs);
  const error = await getSetting(ERROR);
  const asOf = assets.reduce<string | null>((d, a) => (d && d > a.date ? d : a.date), null);
  return {
    asOf,
    assets,
    pairs,
    macro,
    surprises,
    prices,
    setups: topSetups(pairs),
    history: await scoreHistory(userId),
    notice: error ? `${error} ${asOf ? `Showing the report as of ${asOf}.` : "No report is saved yet."}` : null,
  };
}
