import "server-only";
import { all, now, one, run } from "../db";
import type { DailyEntry, DailyInput } from "@/lib/domain/types";

type Row = { date: string; plan: string; recap: string; rating: number | null; updated_at: string };

const toEntry = (r: Row): DailyEntry => ({ date: r.date, plan: r.plan, recap: r.recap, rating: r.rating, updatedAt: r.updated_at });

export async function getDay(userId: number, date: string): Promise<DailyEntry | null> {
  const r = (await one("SELECT * FROM daily_journal WHERE user_id = ? AND date = ?", userId, date)) as Row | undefined;
  return r ? toEntry(r) : null;
}

export async function listDays(userId: number): Promise<DailyEntry[]> {
  const rows = (await all("SELECT * FROM daily_journal WHERE user_id = ? ORDER BY date DESC", userId)) as Row[];
  return rows.map(toEntry);
}

/** An entry with nothing left in it goes away. */
export async function saveDay(userId: number, d: DailyInput): Promise<DailyEntry | null> {
  if (!d.plan.trim() && !d.recap.trim() && d.rating === null) {
    await run("DELETE FROM daily_journal WHERE user_id = ? AND date = ?", userId, d.date);
    return null;
  }
  await run(`INSERT INTO daily_journal (user_id, date, plan, recap, rating, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, date) DO UPDATE SET plan = excluded.plan, recap = excluded.recap, rating = excluded.rating, updated_at = excluded.updated_at`, userId, d.date, d.plan, d.recap, d.rating, now());
  return getDay(userId, d.date);
}
