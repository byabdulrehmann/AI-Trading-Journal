import "server-only";
import { quarterOnQuarter, scoreMacro, yearOnYear, type CurrencyMacro, type Observation } from "@/lib/domain/macro";
import { dbnId, INFLATION_SERIES, UNEMPLOYMENT_SERIES } from "./dbnomics";
import { all, claim, deleteSetting, getSetting, putSetting, run, tx } from "../db";
import { decrypt, encrypt } from "../crypto";

/**
 * Macro readings from FRED (St. Louis Fed). One key serves the whole install, set by the owner and stored
 * encrypted like MT5 passwords. Only the key and the series ids are sent; nothing about anyone's trading.
 */

const API = "https://api.stlouisfed.org/fred/series/observations";
const KEY = "install:fred-key";
const FETCHED = "fred:fetched";

/**
 * The series per economy, checked for freshness on 2026-11-18. FRED has no up-to-date euro area unemployment rate,
 * and the OECD's CPI series it carried stopped in 2025, so inflation isn't scored.
 */
export const MACRO_SERIES: { key: string; rate: string; growth: string; growthIsLevel?: true; unemployment: string | null }[] = [
  { key: "USD", rate: "FEDFUNDS", growth: "NAEXKP01USQ657S", unemployment: "UNRATE" },
  { key: "EUR", rate: "ECBDFR", growth: "CLVMEURSCAB1GQEA19", growthIsLevel: true, unemployment: null },
  { key: "GBP", rate: "IRSTCI01GBM156N", growth: "NAEXKP01GBQ657S", unemployment: "LRHUTTTTGBM156S" },
  { key: "JPY", rate: "IRSTCI01JPM156N", growth: "NAEXKP01JPQ657S", unemployment: "LRHUTTTTJPM156S" },
  { key: "CHF", rate: "IRSTCI01CHM156N", growth: "NAEXKP01CHQ657S", unemployment: "LRUNTTTTCHQ156S" },
  { key: "CAD", rate: "IRSTCI01CAM156N", growth: "NAEXKP01CAQ657S", unemployment: "LRHUTTTTCAM156S" },
  { key: "AUD", rate: "IRSTCI01AUM156N", growth: "NAEXKP01AUQ657S", unemployment: "LRUNTTTTAUM156S" },
  { key: "NZD", rate: "IR3TIB01NZM156N", growth: "NAEXKP01NZQ657S", unemployment: "LRUNTTTTNZQ156S" },
];
// The ECB's rate is daily: FRED averages it to months so it compares with the others.
const MONTHLY = new Set(["ECBDFR"]);
const ALL = [...new Set(MACRO_SERIES.flatMap((s) => [s.rate, s.growth, s.unemployment].filter((x): x is string => !!x)))];

const DAY = 86_400_000;
const REFRESH_AFTER = DAY;
const RETRY_AFTER = 3_600_000;

// The attempt and its error are shared by every server (claim, settings); only this server's own fetch in flight is here.
const g = globalThis as unknown as { __appFredRun?: Promise<void> | null };
const ERROR = "fred:error";

export const hasFredKey = async () => !!await getSetting(KEY);
async function fredKey(): Promise<string | null> {
  const stored = await getSetting(KEY);
  if (!stored) return null;
  try {
    return decrypt(stored);
  } catch {
    return null; // The encryption key changed: an administrator enters it again.
  }
}
/** A new key is fetched with on the next load, without waiting out an earlier failure. */
export async function saveFredKey(key: string | null) {
  if (key) await putSetting(KEY, encrypt(key));
  else (await run("DELETE FROM settings WHERE key = ?", KEY));
  await deleteSetting(FETCHED);
  await deleteSetting("claim:fred");
  await deleteSetting(ERROR);
}

export const FRED_KEY_SHAPE = /^[a-f0-9]{32}$/;

class FredError extends Error {
  readonly badKey: boolean;
  constructor(message: string, badKey = false) {
    super(message);
    this.badKey = badKey;
  }
}

async function observations(seriesId: string, key: string, since: string): Promise<Observation[]> {
  const url = new URL(API);
  for (const [k, v] of Object.entries({ series_id: seriesId, api_key: key, file_type: "json", observation_start: since, ...(MONTHLY.has(seriesId) ? { frequency: "m" } : {}) })) url.searchParams.set(k, v);
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (res.status === 400 || res.status === 403) {
    const message = String(((await res.json().catch(() => ({}))) as { error_message?: unknown }).error_message ?? "");
    if (/api_key/i.test(message)) throw new FredError("FRED didn't accept the key.", true);
  }
  if (!res.ok) throw new FredError(`FRED answered ${res.status} for ${seriesId}.`);
  const data = (await res.json()) as { observations?: unknown };
  if (!Array.isArray(data.observations)) throw new FredError("FRED sent something unexpected.");
  return (data.observations as { date?: unknown; value?: unknown }[]).flatMap((o) => {
    const date = String(o.date ?? "");
    const value = Number(o.value); // FRED writes "." for a missing reading
    return /^\d{4}-\d{2}-\d{2}$/.test(date) && o.value !== "." && Number.isFinite(value) ? [{ date, value }] : [];
  });
}

/** Checks a key before it's saved, with one small request. */
export async function checkFredKey(key: string): Promise<"ok" | "rejected" | "unreachable"> {
  try {
    await observations("FEDFUNDS", key, new Date(Date.now() - 90 * DAY).toISOString().slice(0, 10));
    return "ok";
  } catch (err) {
    return err instanceof FredError && err.badKey ? "rejected" : "unreachable";
  }
}

/**
 * Fetches the last two years of every series, at most daily, all at once (23 requests; FRED allows 120 a minute).
 * Never throws. A series that fails keeps its saved readings and is named in the notice; the rest still update.
 */
export async function refreshFred(): Promise<void> {
  const key = await fredKey();
  if (!key) return;
  const fetched = Number(await getSetting(FETCHED) ?? 0);
  if (Date.now() - fetched < REFRESH_AFTER) return;
  if (g.__appFredRun) return g.__appFredRun;
  if (!(await claim("fred", RETRY_AFTER))) return;
  g.__appFredRun = (async () => {
    try {
      const since = new Date(Date.now() - 2 * 365 * DAY).toISOString().slice(0, 10);
      const results = await Promise.allSettled(ALL.map((id) => observations(id, key, since)));
      const failed = results.flatMap((r, i) => (r.status === "rejected" ? [{ id: ALL[i], err: r.reason as unknown }] : []));
      const put = "INSERT INTO fred_observations (series_id, date, value) VALUES (?, ?, ?) ON CONFLICT (series_id, date) DO UPDATE SET value = excluded.value";
      await tx(async () => {
        for (const [i, r] of results.entries()) if (r.status === "fulfilled") for (const o of r.value) await run(put, ALL[i], o.date, o.value);
        // Some series in: done for today. None in: try again in an hour.
        if (failed.length < ALL.length) await putSetting(FETCHED, String(Date.now()));
      });
      const badKey = failed.find((f) => f.err instanceof FredError && f.err.badKey);
      const error = badKey
        ? (badKey.err as FredError).message
        : failed.length === ALL.length
          ? failed[0].err instanceof Error && failed[0].err.name === "TimeoutError" ? "FRED didn't answer in time." : "Couldn't reach FRED."
          : failed.length
            ? `FRED didn't send ${failed.map((f) => f.id).join(", ")}.`
            : null;
      await (error ? putSetting(ERROR, error) : deleteSetting(ERROR));
    } catch {
      await putSetting(ERROR, "Couldn't save the FRED readings.").catch(() => {});
    } finally {
      g.__appFredRun = null;
    }
  })();
  return g.__appFredRun;
}

export interface Macro {
  configured: boolean;
  currencies: CurrencyMacro[];
  notice: string | null;
}

/** The macro scores from the saved readings. Reads only the database. */
export async function macro(): Promise<Macro> {
  const rows = (await all("SELECT series_id, date, value FROM fred_observations ORDER BY date")) as { series_id: string; date: string; value: number }[];
  const bySeries = new Map<string, Observation[]>();
  for (const r of rows) {
    if (!bySeries.has(r.series_id)) bySeries.set(r.series_id, []);
    bySeries.get(r.series_id)!.push({ date: r.date, value: r.value });
  }
  const get = (id: string | null) => (id ? (bySeries.get(id) ?? []) : []);
  // Inflation, and unemployment FRED lacks, come from DBnomics (dbnomics.ts) into the same table.
  const inflation = (key: string) => {
    const s = INFLATION_SERIES.find((x) => x.key === key);
    return s ? (s.index ? yearOnYear(get(dbnId(s.id))) : get(dbnId(s.id))) : [];
  };
  const unemployment = (s: (typeof MACRO_SERIES)[number]) => get(s.unemployment ?? (UNEMPLOYMENT_SERIES[s.key] ? dbnId(UNEMPLOYMENT_SERIES[s.key]) : null));
  const currencies = rows.length
    ? scoreMacro(MACRO_SERIES.map((s) => ({ key: s.key, rate: get(s.rate), growth: s.growthIsLevel ? quarterOnQuarter(get(s.growth)) : get(s.growth), unemployment: unemployment(s), inflation: inflation(s.key) })))
    : [];
  const error = await getSetting(ERROR);
  return { configured: await hasFredKey(), currencies, notice: error && await hasFredKey() ? `${error} ${rows.length ? "Showing the readings saved before." : ""}`.trim() : null };
}
