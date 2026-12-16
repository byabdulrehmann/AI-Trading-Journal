import "server-only";
import { all, now, one, run, tx } from "./db";
import { isAdmin, requestPasswordReset } from "./auth";
import { audit } from "./repo/audit";
import { deleteAllData } from "./repo/journal";
import { emails, notify } from "./email";

/**
 * What an administrator sees about each account: who it is and how much it's used, never what's in the journal.
 * Every action is recorded in the audit log under the administrator who took it.
 */
export interface AdminUser {
  id: number;
  email: string;
  name: string;
  createdAt: string;
  emailVerified: boolean;
  suspendedAt: string | null;
  isAdmin: boolean;
  /** The last sign-in from any browser; null after 90 days without one. */
  lastSignInAt: string | null;
  trades: number;
  coachMessages: number;
}

export const USERS_PAGE = 50;

/** Newest accounts first, filtered by email or name. */
export async function listUsers(query: string, offset: number): Promise<{ users: AdminUser[]; total: number }> {
  const q = query.trim().toLowerCase();
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const where = "(? = '' OR lower(u.email) LIKE ? ESCAPE '\\' OR lower(u.name) LIKE ? ESCAPE '\\')";
  const rows = await all<Record<string, unknown>>(
    `SELECT u.id, u.email, u.name, u.created_at, u.email_verified_at, u.suspended_at,
       (SELECT MAX(last_seen_at) FROM known_browsers b WHERE b.user_id = u.id) AS last_sign_in_at,
       (SELECT COUNT(*) FROM trades t WHERE t.user_id = u.id) AS trades,
       (SELECT COUNT(*) FROM jarvis_messages m JOIN jarvis_conversations c ON c.id = m.conversation_id WHERE c.user_id = u.id AND m.role = 'user') AS coach_messages
     FROM users u WHERE ${where} ORDER BY u.created_at DESC, u.id DESC LIMIT ? OFFSET ?`,
    q, like, like, USERS_PAGE, offset);
  const total = (await one<{ n: number }>(`SELECT COUNT(*) AS n FROM users u WHERE ${where}`, q, like, like))?.n ?? 0;
  return {
    total,
    users: rows.map((r) => ({
      id: r.id as number,
      email: r.email as string,
      name: r.name as string,
      createdAt: r.created_at as string,
      emailVerified: !!r.email_verified_at,
      suspendedAt: (r.suspended_at as string | null) ?? null,
      isAdmin: isAdmin(r.email as string, r.email_verified_at),
      lastSignInAt: (r.last_sign_in_at as string | null) ?? null,
      trades: Number(r.trades),
      coachMessages: Number(r.coach_messages),
    })),
  };
}

type Outcome = { ok: true } | { ok: false; status: number; error: string };

/** The account an administrator may suspend or delete: not their own, and not another administrator's. */
async function target(adminId: number, userId: number): Promise<{ id: number; email: string } | Exclude<Outcome, { ok: true }>> {
  if (userId === adminId) return { ok: false, status: 400, error: "You can't do that to your own account." };
  const row = await one<{ id: number; email: string; email_verified_at: string | null }>("SELECT id, email, email_verified_at FROM users WHERE id = ?", userId);
  if (!row) return { ok: false, status: 404, error: "Account not found." };
  // An unconfirmed account on an admin address isn't protected: it may be someone squatting the address.
  if (isAdmin(row.email, row.email_verified_at)) return { ok: false, status: 400, error: "That's an administrator. Remove them from ADMIN_EMAILS first." };
  return row;
}

/** Suspending signs the account out everywhere; lifting it gives the account back as it was. */
export async function setSuspended(adminId: number, userId: number, suspended: boolean): Promise<Outcome> {
  const t = await target(adminId, userId);
  if ("ok" in t) return t;
  await tx(async () => {
    await run("UPDATE users SET suspended_at = ? WHERE id = ?", suspended ? now() : null, userId);
    if (suspended) await run("DELETE FROM sessions WHERE user_id = ?", userId);
    await audit(adminId, suspended ? "admin.user_suspended" : "admin.user_unsuspended", "user", userId);
  });
  return { ok: true };
}

/** Emails the account holder a password-reset link. The administrator never sees the link. */
export async function sendReset(adminId: number, userId: number): Promise<Outcome> {
  const row = await one<{ email: string }>("SELECT email FROM users WHERE id = ?", userId);
  if (!row) return { ok: false, status: 404, error: "Account not found." };
  await requestPasswordReset(row.email);
  await audit(adminId, "admin.reset_sent", "user", userId);
  return { ok: true };
}

/** Deletes the account and everything in it, as the holder's own "delete account" does. `confirm` must be its email. */
export async function deleteUser(adminId: number, userId: number, confirm: string): Promise<Outcome> {
  const t = await target(adminId, userId);
  if ("ok" in t) return t;
  if (confirm.trim().toLowerCase() !== t.email.toLowerCase()) return { ok: false, status: 400, error: "Type the account's email to confirm." };
  await deleteAllData(userId);
  await tx(async () => {
    await run("DELETE FROM users WHERE id = ?", userId);
    await audit(adminId, "admin.user_deleted", "user", userId);
  });
  await notify(emails.accountDeletedByAdmin(t.email));
  return { ok: true };
}
