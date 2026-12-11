import "server-only";
import type { Observation } from "@/lib/domain/macro";
import { claim, deleteSetting, getSetting, putSetting, run, tx } from "../db";

/**
 * Inflation (and the euro area's unemployment rate, which FRED lacks) from national statistics offices, through
 * DBnomics' free API. No key; only series ids are sent. Saved in fred_observations under "dbn:<provider/dataset/series>".
 * Each series and its licence is listed in docs/LICENSES.md: keep the two in step.
 */

const API = "https://api.db.nomics.world/v22/series";
const FETCHED = "dbnomics:fetched";
const ERROR = "dbnomics:error";

/** Inflation per economy, checked for freshness on 2026-12-11. `index`: a price level, turned into % y/y when scored. */
export const INFLATION_SERIES: { key: string; id: string; index?: true }[] = [
  // BLS's CPI on DBnomics stopped in 2025-01, so the US uses BEA's PCE price index (the Fed's own target measure).
  { key: "USD", id: "BEA/NIPA-T20804/DPCERG-M", index: true },
  { key: "EUR", id: "ECB/HICP/M.U2.N.000000.4D0.ANR" },
  { key: "GBP", id: "ONS/MM23/D7G7.M" },
  { key: "JPY", id: "STATJP/CPIm/001", index: true },
  // DBnomics has no SNB, FSO, StatCan CPI or Stats NZ: these three come through the OECD, and lag by months.
  { key: "CHF", id: "OECD/DSD_PRICES@DF_PRICES_ALL/CHE.M.N.CPI.PA._T.N.GY" },
  { key: "CAD", id: "OECD/DSD_PRICES@DF_PRICES_ALL/CAN.M.N.CPI.PA._T.N.GY" },
  { key: "AUD", id: "RBA/G1/GCPIAGYP" },
  { key: "NZD", id: "OECD/DSD_PRICES@DF_PRICES_ALL/NZL.Q.N.CPI.PA._T.N.GY" },
];
/** Unemployment for economies FRED has none for. */
export const UNEMPLOYMENT_SERIES: Record<string, string> = { EUR: "Eurostat/une_rt_m/M.SA.TOTAL.PC_ACT.T.EA21" };

const ALL = [...INFLATION_SERIES.map((s) => s.id), ...Object.values(UNEMPLOYMENT_SERIES)];
export const dbnId = (id: string) => `dbn:${id}`;

const DAY = 86_400_000;
const REFRESH_AFTER = DAY;
const RETRY_AFTER = 3_600_000;

const g = globalThis as unknown as { __appDbnomicsRun?: Promise<void> | null };

async function observations(id: string, since: string): Promise<Observation[]> {
  const res = await fetch(`${API}/${id}?observations=1&format=json`, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`DBnomics answered ${res.status} for ${id}.`);
  const doc = ((await res.json()) as { series?: { docs?: { period_start_day?: unknown; value?: unknown }[] } }).series?.docs?.[0];
  if (!doc || !Array.isArray(doc.period_start_day) || !Array.isArray(doc.value)) throw new Error(`DBnomics sent something unexpected for ${id}.`);
  const values = doc.value as unknown[];
  return (doc.period_start_day as unknown[]).flatMap((d, i) => {
    const date = String(d);
    const value = values[i]; // "NA" for a missing reading
    return /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= since && typeof value === "number" && Number.isFinite(value) ? [{ date, value }] : [];
  });
}

/**
 * Fetches the last three years of every series (a year more than FRED's, so an index has a year to compare with),
 * at most daily. Never throws. A series that fails keeps its saved readings; the error is kept in settings.
 */
export async function refreshDbnomics(): Promise<void> {
  const fetched = Number(await getSetting(FETCHED) ?? 0);
  if (Date.now() - fetched < REFRESH_AFTER) return;
  if (g.__appDbnomicsRun) return g.__appDbnomicsRun;
  if (!(await claim("dbnomics", RETRY_AFTER))) return;
  g.__appDbnomicsRun = (async () => {
    try {
      const since = new Date(Date.now() - 3 * 365 * DAY).toISOString().slice(0, 10);
      const results = await Promise.allSettled(ALL.map((id) => observations(id, since)));
      const failed = results.flatMap((r, i) => (r.status === "rejected" ? [ALL[i]] : []));
      const put = "INSERT INTO fred_observations (series_id, date, value) VALUES (?, ?, ?) ON CONFLICT (series_id, date) DO UPDATE SET value = excluded.value";
      await tx(async () => {
        for (const [i, r] of results.entries()) if (r.status === "fulfilled") for (const o of r.value) await run(put, dbnId(ALL[i]), o.date, o.value);
        if (failed.length < ALL.length) await putSetting(FETCHED, String(Date.now()));
      });
      const error = failed.length === ALL.length ? "Couldn't reach DBnomics." : failed.length ? `DBnomics didn't send ${failed.join(", ")}.` : null;
      await (error ? putSetting(ERROR, error) : deleteSetting(ERROR));
    } catch {
      await putSetting(ERROR, "Couldn't save the DBnomics readings.").catch(() => {});
    } finally {
      g.__appDbnomicsRun = null;
    }
  })();
  return g.__appDbnomicsRun;
}
