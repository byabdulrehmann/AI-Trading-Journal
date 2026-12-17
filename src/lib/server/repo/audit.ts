import "server-only";
import { all, now, run } from "../db";

/** Always on, unlike the opt-in activity log. Detail must never hold secrets or trade notes. */
export async function audit(userId: number | null, type: string, entity?: string, entityId?: string | number, detail: Record<string, unknown> = {}) {
  await run("INSERT INTO audit_events (user_id, type, entity, entity_id, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)", userId, type, entity ?? null, entityId === undefined ? null : String(entityId), JSON.stringify(detail), now());
}

/**
 * The audit events that change how the site runs, as administrators see them. Users' own events (sign-ins, trades,
 * their own keys) are left out: administrators can't see anyone's journal, and that includes what they do in it.
 */
export const ADMIN_EVENTS: Record<string, string> = {
  "admin.user_suspended": "Suspended an account",
  "admin.user_unsuspended": "Lifted a suspension",
  "admin.user_deleted": "Deleted an account",
  "admin.reset_sent": "Sent a password reset link",
  "admin.ai_budget_set": "Changed the AI budget",
  "admin.ai_limits_set": "Changed the AI message limits",
  "admin.ai_prompt_samples_set": "Turned AI prompt samples on or off",
  "admin.ai_prompt_sample_viewed": "Read an AI prompt sample",
  "admin.error_resolved": "Marked an error fixed",
  "admin.early_access_deleted": "Deleted an early-access request",
  "admin.two_step_enabled": "Turned on two-step sign-in",
  "admin.two_step_disabled": "Turned off two-step sign-in",
  "admin.two_step_verified": "Passed two-step sign-in",
  "admin.two_step_failed": "Entered a wrong two-step code",
  "signup.opened": "Opened sign-ups",
  "signup.closed": "Closed sign-ups",
  "ai_key.shared": "Shared the AI key with every account",
  "ai_key.unshared": "Stopped sharing the AI key",
  "fred_key.saved": "Saved the FRED key",
  "fred_key.removed": "Removed the FRED key",
  "voice.reference_uploaded": "Uploaded a coach voice recording",
  "voice.reference_removed": "Removed the coach voice recording",
  "voice.approved": "Turned the coach voice on for everyone",
  "voice.withdrawn": "Took the coach voice back to administrators",
};

export interface AdminEvent {
  id: number;
  at: string;
  /** Null once that administrator's account is deleted. */
  by: string | null;
  action: string;
  /** The account acted on, when there was one: its email, or null once it's deleted. */
  target: string | null;
  detail: Record<string, unknown>;
}

/** audit_events.id is a 32-bit INTEGER. */
export const MAX_ID = 2_147_483_647;

/** Newest first, `limit` at a time; pass the last id seen as `before` for the next page. */
export async function adminActivity(before?: number, limit = 50): Promise<{ events: AdminEvent[]; more: boolean }> {
  const types = Object.keys(ADMIN_EVENTS);
  const rows = await all<{ id: number; type: string; created_at: string; by: string | null; entity: string | null; target: string | null; detail: string }>(
    `SELECT a.id, a.type, a.created_at, a.entity, a.detail, actor.email AS by, target.email AS target
       FROM audit_events a
       LEFT JOIN users actor ON actor.id = a.user_id
       LEFT JOIN users target ON a.entity = 'user' AND target.id::text = a.entity_id
      WHERE a.type IN (${types.map(() => "?").join(", ")}) AND a.id < ?
      ORDER BY a.id DESC LIMIT ?`,
    ...types, before ?? MAX_ID, limit + 1,
  );
  return {
    more: rows.length > limit,
    events: rows.slice(0, limit).map((r) => ({ id: r.id, at: r.created_at, by: r.by, action: ADMIN_EVENTS[r.type], target: r.entity === "user" ? r.target : null, detail: JSON.parse(r.detail) })),
  };
}
