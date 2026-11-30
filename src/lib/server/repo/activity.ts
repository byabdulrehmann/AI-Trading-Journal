import "server-only";
import { all, now, run } from "../db";
import { getSettings } from "./settings";
import type { ActivityEvent } from "@/lib/domain/types";

/** Writes only when the user has opted in to activity tracking. */
export async function recordActivity(userId: number, type: string, detail: Record<string, unknown> = {}) {
  if (!(await getSettings(userId)).activityTracking) return;
  await run("INSERT INTO activity_log (user_id, type, detail, created_at) VALUES (?, ?, ?, ?)", userId, type, JSON.stringify(detail), now());
}

export async function listActivity(userId: number, limit = 200): Promise<ActivityEvent[]> {
  const rows = (await all("SELECT id, type, detail, created_at FROM activity_log WHERE user_id = ? ORDER BY id DESC LIMIT ?", userId, limit)) as { id: number; type: string; detail: string; created_at: string }[];
  return rows.map((r) => ({ id: r.id, type: r.type, detail: JSON.parse(r.detail), createdAt: r.created_at }));
}

export async function clearActivity(userId: number): Promise<number> {
  return Number((await run("DELETE FROM activity_log WHERE user_id = ?", userId)));
}
