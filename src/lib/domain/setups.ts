import type { PairPositioning } from "./positioning";

/**
 * Top setups: the markets whose score is strongest and whose parts mostly point the same way. Context for a review,
 * never a signal to trade.
 */
export interface Setup {
  symbol: string;
  score: number;
  bias: "bullish" | "bearish";
  /** How many of the scored parts point the way of the score, out of how many there are. */
  agree: number;
  of: number;
  /** The parts, strongest first, in words. */
  reasons: string[];
}

const MIN_SCORE = 0.3;
const MIN_PARTS = 2;
const LABELS = { cot: "positioning", macro: "macro", surprise: "surprises", seasonal: "seasonality", trend: "trend" } as const;

export function topSetups(markets: PairPositioning[], max = 3): Setup[] {
  return markets
    .flatMap((m) => {
      if (Math.abs(m.score) < MIN_SCORE || m.bias === "neutral") return [];
      const parts = (Object.keys(LABELS) as (keyof typeof LABELS)[]).flatMap((k) => (m[k] === null ? [] : [{ k, v: m[k] as number }]));
      const sign = Math.sign(m.score);
      const agree = parts.filter((p) => Math.sign(p.v) === sign).length;
      // Most parts must agree: two of two, two of three, three of four or five.
      if (parts.length < MIN_PARTS || agree * 3 < parts.length * 2) return [];
      const reasons = [...parts].sort((a, b) => Math.abs(b.v) - Math.abs(a.v)).map((p) => `${LABELS[p.k]} ${p.v > 0 ? "for" : "against"}`);
      return [{ symbol: m.symbol, score: m.score, bias: m.bias, agree, of: parts.length, reasons }];
    })
    .sort((a, b) => Math.abs(b.score) - Math.abs(a.score))
    .slice(0, max);
}
