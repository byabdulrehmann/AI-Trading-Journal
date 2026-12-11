/**
 * Rates and carry per pair, from each currency's latest policy rate. Pure: no fetching, and a missing rate
 * (including a metal such as XAU or XAG, which has no policy rate) gives null fields, never an invented number.
 */

export interface PolicyRate {
  key: string; // currency, e.g. "USD"
  rate: number | null; // %
  date: string | null; // ISO date of that rate
}

export interface Carry {
  pair: string;
  base: number | null;
  quote: number | null;
  /** Base minus quote, percentage points, 2 decimals. */
  diff: number | null;
  /** The side that earns the carry when held; "none" under the threshold. */
  side: "long" | "short" | "none" | null;
  /** The older of the two rate dates. */
  asOf: string | null;
}

export const CARRY_THRESHOLD = 0.25;

export function carryFor(rates: PolicyRate[], pairs: string[]): Carry[] {
  const byKey = new Map(rates.map((r) => [r.key.toUpperCase(), r]));
  return pairs.map((pair) => {
    const b = byKey.get(pair.slice(0, 3).toUpperCase());
    const q = byKey.get(pair.slice(3, 6).toUpperCase());
    const base = b?.rate ?? null;
    const quote = q?.rate ?? null;
    if (base == null || quote == null) return { pair, base, quote, diff: null, side: null, asOf: null };
    const diff = Math.round((base - quote) * 100) / 100;
    const side = Math.abs(diff) < CARRY_THRESHOLD ? "none" : diff > 0 ? "long" : "short";
    const asOf = b?.date && q?.date ? (b.date < q.date ? b.date : q.date) : null; // ISO dates sort as strings
    return { pair, base, quote, diff, side, asOf };
  });
}

/** Largest absolute differential first; pairs without one go last. */
export function rankByCarry(rows: Carry[]): Carry[] {
  return [...rows].sort((a, b) => (b.diff == null ? -1 : Math.abs(b.diff)) - (a.diff == null ? -1 : Math.abs(a.diff)));
}
