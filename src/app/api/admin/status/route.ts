import { requireAdmin } from "@/lib/server/auth";
import { json } from "@/lib/server/http";
import { lastScheduledRun, runChecks } from "@/lib/server/status";

/** Administrators only: every check as it stands now, and when the scheduled check last ran. */
export async function GET() {
  const user = await requireAdmin();
  if (user instanceof Response) return user;
  const last = await lastScheduledRun().catch(() => null);
  // It runs every 15 minutes; an hour without a run means it stopped.
  const scheduledLate = !!last && Date.now() - Date.parse(last) > 3_600_000;
  return json({ checks: await runChecks(), lastScheduledRun: last, scheduledLate, scheduled: process.env.NODE_ENV === "production" });
}
