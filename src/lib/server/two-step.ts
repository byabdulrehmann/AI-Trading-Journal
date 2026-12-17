import "server-only";
import { cookies } from "next/headers";
import { COOKIE, checkPassword, clearRateLimit, codeHash, hashToken, makeRecoveryCode, rateLimited, type User } from "./auth";
import { decrypt, encrypt } from "./crypto";
import { now, one, run, tx } from "./db";
import { audit } from "./repo/audit";
import { BRAND } from "../brand";
import qrcode from "qrcode-generator";
import { matchStep, newSecret, otpauthUri } from "./totp";

/**
 * Two-step sign-in for administrators. The secret lives encrypted on the user; passing the check stamps this session,
 * and auth.ts gives admin rights only to a session stamped in the last 12 hours.
 */
const BACKUP_CODES = 10;
/** Five tries in 15 minutes per account: a 6-digit code can't be guessed in that, and a backup code even less. */
const MAX_TRIES = 5;

interface TotpRow { email: string; totp_cipher: string | null; totp_enabled_at: string | null; totp_backup: string | null }
const load = (userId: number) => one<TotpRow>("SELECT email, totp_cipher, totp_enabled_at, totp_backup FROM users WHERE id = ?", userId);

/** Administrators by email only, whether or not this session has passed yet. */
export const mayUseTwoStep = (user: User) => user.isAdmin || user.twoStep !== null;

async function stampSession() {
  const token = (await cookies()).get(COOKIE)?.value;
  if (token) await run("UPDATE sessions SET two_step_at = ? WHERE token_hash = ?", now(), hashToken(token));
}

/** Uses up the step a code belongs to, so the same code can't be used twice, here or in another browser. */
async function claimStep(userId: number, step: number): Promise<boolean> {
  return !!(await one("UPDATE users SET totp_last_step = ? WHERE id = ? AND (totp_last_step IS NULL OR totp_last_step < ?) RETURNING id", step, userId, step));
}

/** A new secret for the app to add; replaces any earlier unfinished one. Refused once two-step is on. */
export async function startSetup(user: User): Promise<{ secret: string; uri: string; qr: string } | null> {
  const row = await load(user.id);
  if (!row || row.totp_enabled_at) return null;
  const secret = newSecret();
  await run("UPDATE users SET totp_cipher = ?, totp_last_step = NULL WHERE id = ?", encrypt(secret), user.id);
  const uri = otpauthUri(secret, row.email, BRAND);
  return { secret, uri, qr: qrImage(uri) };
}

/** The link as a QR code image (a GIF data URL), drawn here so the secret never goes to an outside service. */
export function qrImage(text: string): string {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  return qr.createDataURL(4); // 4px modules, shown at natural size; the default margin is the 4-module quiet zone scanners need
}

export type CheckResult = { ok: true; backupCodes?: string[] } | { ok: false; status: number; error: string };
const tooMany: CheckResult = { ok: false, status: 429, error: "Too many tries. Wait 15 minutes, then try again." };

/** Finishes setup with the first code from the app: turns two-step on, passes this session, and returns the backup codes once. */
export async function finishSetup(user: User, code: string): Promise<CheckResult> {
  const row = await load(user.id);
  if (!row?.totp_cipher || row.totp_enabled_at) return { ok: false, status: 409, error: "Start the setup again." };
  if (await rateLimited(`two-step:${user.id}`, MAX_TRIES)) return tooMany;
  const step = matchStep(decrypt(row.totp_cipher), code);
  if (step === null || !(await claimStep(user.id, step))) {
    await audit(user.id, "admin.two_step_failed", "user", user.id, { during: "setup" });
    return { ok: false, status: 400, error: "That code didn't match. Check the app shows this account, and that your phone's clock is right." };
  }
  const codes = Array.from({ length: BACKUP_CODES }, () => makeRecoveryCode(2));
  await tx(async () => {
    await run("UPDATE users SET totp_enabled_at = ?, totp_backup = ? WHERE id = ?", now(), JSON.stringify(codes.map(codeHash)), user.id);
    await stampSession();
    await audit(user.id, "admin.two_step_enabled", "user", user.id);
  });
  await clearRateLimit(`two-step:${user.id}`);
  return { ok: true, backupCodes: codes };
}

/** A 6-digit code from the app, or one of the backup codes (each works once). Passes this session for 12 hours. */
export async function verify(user: User, code: string): Promise<CheckResult> {
  const row = await load(user.id);
  if (!row?.totp_cipher || !row.totp_enabled_at) return { ok: false, status: 409, error: "Two-step sign-in isn't set up yet." };
  if (await rateLimited(`two-step:${user.id}`, MAX_TRIES)) return tooMany;
  const step = matchStep(decrypt(row.totp_cipher), code);
  let method: "app" | "backup" | null = step !== null && (await claimStep(user.id, step)) ? "app" : null;
  if (!method && row.totp_backup) {
    const hashes = JSON.parse(row.totp_backup) as string[];
    const given = codeHash(code);
    if (hashes.includes(given)) {
      // Only if nobody used a code in between: the same backup code can't pass twice.
      const left = hashes.filter((h) => h !== given);
      if (await one("UPDATE users SET totp_backup = ? WHERE id = ? AND totp_backup = ? RETURNING id", JSON.stringify(left), user.id, row.totp_backup)) method = "backup";
    }
  }
  if (!method) {
    await audit(user.id, "admin.two_step_failed", "user", user.id, { during: "sign-in" });
    return { ok: false, status: 400, error: "That code didn't match. Use the newest code in the app, or a backup code." };
  }
  await stampSession();
  await audit(user.id, "admin.two_step_verified", "user", user.id, { method });
  await clearRateLimit(`two-step:${user.id}`);
  return { ok: true };
}

/** Turns two-step off, for a new phone: needs the password and a session that passed. Every session loses admin rights until it's set up again. */
export async function disable(user: User, password: string): Promise<CheckResult> {
  if (!user.isAdmin) return { ok: false, status: 403, error: "Confirm it's you with your authenticator app first." };
  if (await rateLimited(`two-step:${user.id}`, MAX_TRIES)) return tooMany;
  if (!(await checkPassword(user.id, password))) return { ok: false, status: 400, error: "That password isn't right." };
  await tx(async () => {
    await run("UPDATE users SET totp_cipher = NULL, totp_enabled_at = NULL, totp_last_step = NULL, totp_backup = NULL WHERE id = ?", user.id);
    await run("UPDATE sessions SET two_step_at = NULL WHERE user_id = ?", user.id);
    await audit(user.id, "admin.two_step_disabled", "user", user.id);
  });
  return { ok: true };
}

/** How many backup codes are left, for the settings screen. */
export async function backupCodesLeft(userId: number): Promise<number> {
  const row = await load(userId);
  return row?.totp_backup ? (JSON.parse(row.totp_backup) as string[]).length : 0;
}
