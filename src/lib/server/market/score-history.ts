import "server-only";
import type { PairPositioning } from "@/lib/domain/positioning";
import { all, run } from "../db";

/** Each market's score once a day per user, for the score history. The first look each UTC day keeps it. */

const DAYS = 180;
export type ScorePoint = { date: string; score: number };

export async function saveScores(userId: number, markets: PairPositioning[], now = new Date()): Promise<void> {
  if (!markets.length) return;
  const date = now.toISOString().slice(0, 10);
  await run(
    `INSERT INTO market_scores (user_id, date, symbol, score, parts) VALUES ${markets.map(() => "(?, ?, ?, ?, ?)").join(", ")} ON CONFLICT (user_id, symbol, date) DO NOTHING`,
    ...markets.flatMap((m) => [userId, date, m.symbol, m.score, JSON.stringify({ cot: m.cot, macro: m.macro, surprise: m.surprise, seasonal: m.seasonal, trend: m.trend })]),
  );
}

/** The last 180 days of saved scores per market, oldest first. */
export async function scoreHistory(userId: number, now = new Date()): Promise<Record<string, ScorePoint[]>> {
  const since = new Date(now.getTime() - DAYS * 86_400_000).toISOString().slice(0, 10);
  const rows = await all<{ symbol: string; date: string; score: number }>("SELECT symbol, date, score FROM market_scores WHERE user_id = ? AND date >= ? ORDER BY date", userId, since);
  const out: Record<string, ScorePoint[]> = {};
  for (const r of rows) (out[r.symbol] ??= []).push({ date: r.date, score: r.score });
  return out;
}
