import "server-only";
import { TIMEFRAME_SECONDS, type Bar, type Timeframe } from "@/lib/domain/bars";
import type { EventData, Impact } from "@/lib/domain/econ";
import { zoneInstant } from "@/lib/domain/zone";
import { MarketDataError, type MarketData } from "./provider";

/**
 * Financial Modeling Prep, stable API (checked against their docs on 2026-11-28). Their standard plans are for
 * personal use only: a commercial site needs FMP's commercial licence before this key goes live.
 */
const API = "https://financialmodelingprep.com/stable";
const DAY = 86_400;

/** Intraday series FMP has for forex; 15-minute bars are built from 5-minute ones. */
const INTRADAY: Partial<Record<Timeframe, string>> = { M1: "1min", M5: "5min", H1: "1hour" };
/** Days per intraday request: the docs ask for longer ranges to be split, and 1-minute data is dense. */
const CHUNK_DAYS: Partial<Record<Timeframe, number>> = { M1: 3, M5: 30, H1: 90 };
/** Forex intraday times are US Eastern, per FMP's FAQ ("forex data is EST"), with daylight saving. */
const FOREX_ZONE = "America/New_York";

/** The calendar is kept to the currencies a forex and gold journal trades, medium and high impact. */
const CURRENCIES = new Set(["USD", "EUR", "GBP", "JPY", "CHF", "CAD", "AUD", "NZD", "CNY"]);
const IMPACT: Record<string, Impact> = { High: "high", Medium: "medium" };

const day = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);

/** "2026-07-30 13:15:00" in US Eastern time → UTC epoch seconds. */
export function easternSeconds(stamp: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(stamp);
  return m ? zoneInstant(+m[1], +m[2], +m[3], +m[4], +m[5], FOREX_ZONE) / 1000 : null;
}

type Row = Record<string, unknown>;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** FMP candle rows → bars. Rows that don't parse are skipped. */
export function parseBars(rows: unknown, time: (date: string) => number | null): Bar[] {
  if (!Array.isArray(rows)) return [];
  return (rows as Row[]).flatMap((r) => {
    const t = typeof r.date === "string" ? time(r.date) : null;
    const [o, h, l, c] = [num(r.open), num(r.high), num(r.low), num(r.close)];
    return t !== null && o !== null && h !== null && l !== null && c !== null ? [{ t, o, h, l, c }] : [];
  });
}

/** Daily rows are dated "2026-07-30": the bar opens at that day's 00:00 UTC. */
export const dailySeconds = (date: string) => (/^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(`${date}T00:00:00Z`) / 1000 : null);

const shown = (v: unknown, unit: unknown) => (num(v) === null ? "" : `${v}${typeof unit === "string" ? unit : ""}`);

/**
 * Calendar rows → events. shortcut: the docs don't name the zone of `date`, so it's read as UTC; check one known
 * release against the live feed when the key arrives.
 */
export function parseCalendar(rows: unknown): EventData[] {
  if (!Array.isArray(rows)) return [];
  return (rows as Row[]).flatMap((r) => {
    const m = typeof r.date === "string" ? /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/.exec(r.date) : null;
    const impact = IMPACT[String(r.impact)];
    const currency = String(r.currency ?? "").toUpperCase();
    const title = String(r.event ?? "").trim().slice(0, 120);
    if (!m || !impact || !CURRENCIES.has(currency) || !title) return [];
    return [{ at: new Date(`${m[1]}T${m[2]}:00Z`).toISOString(), allDay: false, currency, title, impact, actual: shown(r.actual, r.unit), forecast: shown(r.estimate, r.unit), previous: shown(r.previous, r.unit) }];
  });
}

/** 5-minute bars → 15-minute bars, on the quarter hour. */
export function toQuarterHours(bars: Bar[]): Bar[] {
  const out: Bar[] = [];
  for (const b of bars) {
    const t = b.t - (b.t % 900);
    const last = out.at(-1);
    if (last?.t === t) Object.assign(last, { h: Math.max(last.h, b.h), l: Math.min(last.l, b.l), c: b.c });
    else out.push({ t, o: b.o, h: b.h, l: b.l, c: b.c });
  }
  return out;
}

export function fmp(key: string): MarketData {
  async function get(path: string, params: Record<string, string>): Promise<unknown> {
    const url = new URL(`${API}/${path}`);
    for (const [k, v] of Object.entries({ ...params, apikey: key })) url.searchParams.set(k, v);
    let res: Response;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(20_000), cache: "no-store" });
    } catch {
      throw new MarketDataError("Financial Modeling Prep didn't answer in time.");
    }
    if (res.status === 401 || res.status === 403) throw new MarketDataError("Financial Modeling Prep refused the request: check MARKET_DATA_API_KEY and that the plan includes this data.");
    if (res.status === 429) throw new MarketDataError("Financial Modeling Prep's request limit was reached. Try again in a minute.");
    if (!res.ok) throw new MarketDataError(`Financial Modeling Prep answered ${res.status}.`);
    return res.json();
  }

  async function intraday(symbol: string, tf: Timeframe, from: number, to: number): Promise<Bar[]> {
    const interval = INTRADAY[tf === "M15" ? "M5" : tf]!;
    const chunk = CHUNK_DAYS[tf === "M15" ? "M5" : tf]! * DAY;
    const out: Bar[] = [];
    // A day either side: the dates are Eastern, so a UTC range can start or end on the neighbouring date there.
    for (let a = from - DAY; a <= to + DAY; a += chunk) {
      const b = Math.min(a + chunk - DAY, to + DAY);
      out.push(...parseBars(await get(`historical-chart/${interval}`, { symbol, from: day(a), to: day(b) }), easternSeconds));
    }
    return out;
  }

  return {
    name: "Financial Modeling Prep",
    async bars(symbol, tf, from, to) {
      const raw = tf === "D1"
        ? parseBars(await get("historical-price-eod/full", { symbol, from: day(from), to: day(to) }), dailySeconds)
        : await intraday(symbol, tf, from, to);
      const sorted = [...new Map(raw.map((b) => [b.t, b])).values()].sort((x, y) => x.t - y.t);
      const bars = tf === "M15" ? toQuarterHours(sorted) : sorted;
      const step = TIMEFRAME_SECONDS[tf];
      return bars.filter((b) => b.t + step > from && b.t <= to);
    },
    async calendar(from, to) {
      // The endpoint takes dates and at most 90 days at a time.
      const out: EventData[] = [];
      for (let a = Date.parse(from) / 1000; a <= Date.parse(to) / 1000; a += 89 * DAY)
        out.push(...parseCalendar(await get("economic-calendar", { from: day(a), to: day(Math.min(a + 88 * DAY, Date.parse(to) / 1000)) })));
      return out;
    },
  };
}
