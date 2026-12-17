import "server-only";
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { cookies, headers } from "next/headers";
import { connection } from "next/server";
import { z } from "zod";
import { all, getSetting, insert, now, one, putSetting, run, tx } from "./db";
import { audit } from "./repo/audit";
import { appLink, emails, notify } from "./email";
import { deleteAllData } from "./repo/journal";

export interface User {
  id: number;
  email: string;
  name: string;
  /** Named in ADMIN_EMAILS: runs the site (who may sign up, shared keys, early-access requests). */
  isAdmin: boolean;
  emailVerified: boolean;
  /** An administrator suspended the account: it can't sign in, and its sessions and connector are refused. */
  suspended: boolean;
  /**
   * An administrator by email whose session hasn't passed the authenticator check lately: "setup" before they've added an
   * app, "code" after. Until it's null, isAdmin is false, so every admin page, API and right waits for the code.
   */
  twoStep: "setup" | "code" | null;
}

export const COOKIE = "jarvis_session";
/** A session ends 14 days after sign-in, or after 3 days without use, whichever comes first. */
const SESSION_DAYS = 14;
const IDLE_DAYS = 3;
const DAY = 86400000;
/** The idle deadline moves forward at most once an hour, so reads don't each turn into a write. */
const SLIDE_MS = 3600000;
const COST = 2 ** 17;
const scryptOptions = (N: number) => ({ N, r: 8, p: 1, maxmem: 256 * 1024 * 1024 });

export const Credentials = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email").max(200),
  password: z.string().min(10, "Use at least 10 characters").max(200),
  name: z.string().trim().max(60).default(""),
});

/** Runs at most `max` jobs at once; the rest wait in order. A finished job hands its slot straight to the next. */
export function slots(max: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async <T>(job: () => Promise<T>): Promise<T> => {
    if (active < max) active++;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await job();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

// Each hash holds about 128 MB, so a burst of sign-ins queues instead of piling up memory.
const hashing = slots(2);

function derive(password: string, salt: Buffer, N: number): Promise<Buffer> {
  return hashing(() => new Promise((resolve, reject) => scrypt(password, salt, 32, scryptOptions(N), (err, key) => (err ? reject(err) : resolve(key)))));
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${COST}$${salt.toString("base64")}$${(await derive(password, salt, COST)).toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [, cost, salt, key] = stored.split("$");
  const expected = Buffer.from(key, "base64");
  const actual = await derive(password, Buffer.from(salt, "base64"), Number(cost));
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

type Row = Record<string, unknown>;
/** From ADMIN_EMAILS, comma separated. */
const adminEmails = () => new Set((process.env.ADMIN_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean));
export const isAdminEmail = (email: string) => adminEmails().has(email.toLowerCase());
/** Listed in ADMIN_EMAILS and confirmed: whoever only typed the address, without its inbox, gets no admin rights. */
export const isAdmin = (email: string, emailVerifiedAt: unknown) => isAdminEmail(email) && !!emailVerifiedAt;
/** How long one authenticator check keeps a session's admin rights. */
export const TWO_STEP_MS = 12 * 3600000;
const twoStepFresh = (at: unknown, t = Date.now()) => typeof at === "string" && t - Date.parse(at) < TWO_STEP_MS;
/** Only currentUser's row carries the session's two_step_at; any other row gets no admin rights. */
const toUser = (r: Row): User => {
  const admin = isAdmin(r.email as string, r.email_verified_at);
  const passed = admin && twoStepFresh(r.two_step_at);
  return {
    id: r.id as number, email: r.email as string, name: r.name as string, isAdmin: passed, emailVerified: !!r.email_verified_at, suspended: !!r.suspended_at,
    twoStep: admin && !passed ? (r.totp_enabled_at ? "code" : "setup") : null,
  };
};

export const userCount = async () => ((await one("SELECT COUNT(*) AS n FROM users")) as { n: number }).n;

/** A new account with an empty journal. The caller sends the confirmation email. */
export async function createUser(email: string, password: string, name: string): Promise<User | "taken"> {
  const hash = await hashPassword(password);
  return tx(async () => {
    if ((await one("SELECT 1 FROM users WHERE lower(email) = lower(?)", email))) return "taken";
    const id = await insert("INSERT INTO users (email, name, password_hash, created_at) VALUES (?, ?, ?, ?)", email, name, hash, now());
    await audit(id, "user.created", "user", id);
    return { id, email, name, isAdmin: false, emailVerified: false, suspended: false, twoStep: null };
  }).catch((err) => {
    // Two signups for one email at the same moment: the unique index stops the second.
    if ((err as { code?: string }).code === "23505") return "taken" as const;
    throw err;
  });
}

// A real hash to compare against when the email is unknown, so timing doesn't reveal which emails exist.
const decoy = hashPassword(randomBytes(16).toString("hex"));

export async function authenticate(email: string, password: string): Promise<User | null> {
  const row = (await one("SELECT * FROM users WHERE lower(email) = lower(?)", email)) as Row | undefined;
  const ok = await verifyPassword(password, row ? (row.password_hash as string) : await decoy);
  return row && ok ? toUser(row) : null;
}

/** "Chrome on Windows": enough to recognise a browser in an email. */
export function browserLabel(ua: string): string {
  const b = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "A browser";
  const os = /Windows/.test(ua) ? "Windows" : /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Mac OS X/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${b} on ${os}` : b;
}

const KNOWN_BROWSER_DAYS = 90;

/** Signs this browser in. newBrowser: the account hasn't signed in from a browser like this one in 90 days. */
export async function startSession(userId: number): Promise<{ newBrowser: boolean; browser: string }> {
  const token = randomBytes(32).toString("base64url");
  const userAgent = ((await headers()).get("user-agent") ?? "").slice(0, 300);
  // The cookie lives as long as the session can; the server enforces the shorter idle deadline.
  const expires = new Date(Date.now() + SESSION_DAYS * DAY);
  await run("DELETE FROM sessions WHERE expires_at < ?", now());
  await run("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)", hashToken(token), userId, now(), new Date(Date.now() + IDLE_DAYS * DAY).toISOString());
  await run("DELETE FROM known_browsers WHERE last_seen_at < ?", new Date(Date.now() - KNOWN_BROWSER_DAYS * DAY).toISOString());
  // xmax = 0 only on a fresh insert: one statement both records the browser and says whether it was new.
  const seen = await one<{ fresh: boolean }>(
    "INSERT INTO known_browsers (user_id, agent_hash, last_seen_at) VALUES (?, ?, ?) ON CONFLICT (user_id, agent_hash) DO UPDATE SET last_seen_at = excluded.last_seen_at RETURNING (xmax = 0) AS fresh",
    userId, hashToken(`ua:${userAgent}`), now());
  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production" && process.env.APP_HTTPS === "1",
    path: "/",
    expires,
  });
  return { newBrowser: !!seen?.fresh, browser: browserLabel(userAgent) };
}

export async function checkPassword(userId: number, password: string): Promise<boolean> {
  const row = (await one("SELECT password_hash FROM users WHERE id = ?", userId)) as { password_hash: string } | undefined;
  return !!row && (await verifyPassword(password, row.password_hash));
}

/** Signs out every device, so a copied cookie stops working. The caller starts a fresh session. */
export async function changePassword(userId: number, current: string, next: string): Promise<boolean> {
  if (!(await checkPassword(userId, current))) return false;
  const hash = await hashPassword(next);
  await tx(async () => {
    await run("UPDATE users SET password_hash = ? WHERE id = ?", hash, userId);
    await run("DELETE FROM sessions WHERE user_id = ?", userId);
    await run("DELETE FROM email_tokens WHERE user_id = ? AND purpose = 'reset'", userId);
    await audit(userId, "password.changed", "user", userId);
  });
  const row = await one<{ email: string }>("SELECT email FROM users WHERE id = ?", userId);
  if (row) await notify(emails.passwordChanged(row.email));
  return true;
}

export async function endSession() {
  const store = await cookies();
  const token = store.get(COOKIE)?.value;
  if (token) (await run("DELETE FROM sessions WHERE token_hash = ?", hashToken(token)));
  store.delete(COOKIE);
}

export async function currentUser(): Promise<User | null> {
  await connection();
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  const hash = hashToken(token);
  const row = (await one("SELECT u.*, s.created_at AS session_created, s.expires_at AS session_expires, s.two_step_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ? AND u.suspended_at IS NULL", hash, now())) as Row | undefined;
  if (!row) return null;
  const deadline = nextDeadline(row.session_created as string, row.session_expires as string, Date.now());
  if (deadline) (await run("UPDATE sessions SET expires_at = ? WHERE token_hash = ?", deadline, hash));
  return toUser(row);
}

/** Where a used session's deadline should move, or null to leave it: idle time from now, never past the 14-day cap. */
export function nextDeadline(createdAt: string, expiresAt: string, at: number): string | null {
  const target = Math.min(Date.parse(createdAt) + SESSION_DAYS * DAY, at + IDLE_DAYS * DAY);
  const current = Date.parse(expiresAt);
  // Sessions from before the idle limit carry a 14-day deadline: pull those in too.
  return current > target || target - current > SLIDE_MS ? new Date(target).toISOString() : null;
}

export interface SessionInfo {
  id: number;
  createdAt: string;
  expiresAt: string;
  current: boolean;
}

/** The user's signed-in browsers. The id is the row number, never anything derived from the token. */
export async function listSessions(userId: number): Promise<SessionInfo[]> {
  const token = (await cookies()).get(COOKIE)?.value;
  const mine = token ? hashToken(token) : "";
  const rows = (await all("SELECT id, token_hash, created_at, expires_at FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY created_at DESC", userId, now())) as Row[];
  return rows.map((r) => ({ id: r.id as number, createdAt: r.created_at as string, expiresAt: r.expires_at as string, current: r.token_hash === mine }));
}

/** Signs out one browser (by id) or every browser but this one (no id). Returns how many were signed out. */
export async function endOtherSessions(userId: number, id?: number): Promise<number> {
  const token = (await cookies()).get(COOKIE)?.value;
  const keep = token ? hashToken(token) : "";
  const res = id
    ? (await run("DELETE FROM sessions WHERE user_id = ? AND id = ? AND token_hash != ?", userId, id, keep))
    : (await run("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?", userId, keep));
  const n = res;
  if (n) await audit(userId, "sessions.ended", "user", userId, { count: n });
  return n;
}

/* ---------- who may create an account: anyone (the default) or nobody new, as an administrator sets it ---------- */

const SIGNUP_KEY = "install:signup";
/** True unless an administrator turned new accounts off. */
export const signupOpen = async () => await getSetting(SIGNUP_KEY) !== "closed";
export async function setSignupOpen(userId: number, open: boolean) {
  await putSetting(SIGNUP_KEY, open ? "open" : "closed");
  await audit(userId, open ? "signup.opened" : "signup.closed");
}

/** A short one-way tag for an email: failed sign-ins to one address can be grouped without storing what was typed. */
export const emailTag = (email: string) => hashToken(`email:${email}`).slice(0, 12);

/** Every API route starts with this. Returns the signed-in user or the 401 to send back. */
export async function requireUser(): Promise<User | Response> {
  return (await currentUser()) ?? Response.json({ error: "Please sign in." }, { status: 401 });
}

/** For what belongs to the site rather than to one user, such as early-access requests. */
export async function requireAdmin(): Promise<User | Response> {
  const user = await requireUser();
  if (user instanceof Response || user.isAdmin) return user;
  if (user.twoStep) return Response.json({ error: "Confirm it's you with your authenticator app first.", twoStep: user.twoStep }, { status: 403 });
  return Response.json({ error: "Only an administrator can do that." }, { status: 403 });
}

const WINDOW_MS = 15 * 60000;
const MAX_ATTEMPTS = 8;

/**
 * True once `key` has been used more than `max` times in the window; each call counts as one use. Counts live in the
 * database, so a restart doesn't reset them and every server process sees the same ones.
 */
export async function rateLimited(key: string, max = MAX_ATTEMPTS, windowMs = WINDOW_MS): Promise<boolean> {
  const t = Date.now();
  // Keys hold whatever email was typed, so finished windows go before they can pile up.
  (await run("DELETE FROM rate_limits WHERE reset_at < ?", t));
  const { count } = (await one("INSERT INTO rate_limits (key, count, reset_at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count = rate_limits.count + 1 RETURNING count", key, t + windowMs)) as { count: number };
  return count > max;
}

/** How many times `key` was used in its current window, without counting this look. */
export const rateCount = async (key: string) =>
  ((await one("SELECT count FROM rate_limits WHERE key = ? AND reset_at >= ?", key, Date.now())) as { count: number } | undefined)?.count ?? 0;

export const clearRateLimit = async (key: string) => (await run("DELETE FROM rate_limits WHERE key = ?", key));

/* ---------- recovery codes: the fallback when the email account itself is lost ---------- */

// 32 symbols, so each random byte maps without bias; no I, O, 0 or 1 to misread.
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** Groups of five, 25 random bits each; four by default (100 bits), written like ABCDE-FGHJK-LMNPQ-RSTUV. */
export function makeRecoveryCode(groups = 4): string {
  const raw = [...randomBytes(groups * 5)].map((b) => CODE_ALPHABET[b % 32]).join("");
  return raw.match(/.{5}/g)!.join("-");
}
export const codeHash = (code: string) => hashToken(code.toUpperCase().replace(/[^A-Z0-9]/g, ""));

/** Replaces the user's recovery code; the old one stops working. The code is returned once and never stored. */
export async function issueRecoveryCode(userId: number): Promise<string> {
  const code = makeRecoveryCode();
  await run("UPDATE users SET recovery_hash = ? WHERE id = ?", codeHash(code), userId);
  await audit(userId, "recovery.issued", "user", userId);
  return code;
}

export const hasRecoveryCode = async (userId: number) =>
  !!((await one("SELECT recovery_hash FROM users WHERE id = ?", userId)) as { recovery_hash: string | null } | undefined)?.recovery_hash;

/**
 * Sets a new password when the email and recovery code match. The code is used up: a new one is issued and
 * returned, and every device is signed out. Null when they don't match, without saying which part was wrong.
 */
export async function resetWithRecoveryCode(email: string, code: string, next: string): Promise<{ user: User; code: string } | null> {
  const row = (await one("SELECT * FROM users WHERE lower(email) = lower(?)", email)) as Row | undefined;
  const given = Buffer.from(codeHash(code), "hex");
  const stored = typeof row?.recovery_hash === "string" ? Buffer.from(row.recovery_hash, "hex") : randomBytes(32);
  if (!row || typeof row.recovery_hash !== "string" || !timingSafeEqual(given, stored)) return null;
  const hash = await hashPassword(next);
  const fresh = makeRecoveryCode();
  const user = toUser(row);
  await tx(async () => {
    await run("UPDATE users SET password_hash = ?, recovery_hash = ? WHERE id = ?", hash, codeHash(fresh), user.id);
    await run("DELETE FROM sessions WHERE user_id = ?", user.id);
    await run("DELETE FROM email_tokens WHERE user_id = ? AND purpose = 'reset'", user.id);
    await audit(user.id, "password.reset", "user", user.id);
  });
  await notify(emails.passwordChanged(user.email));
  return { user, code: fresh };
}

/* ---------- links in emails: confirming the address, resetting the password ---------- */

type Purpose = "verify" | "reset";
const TOKEN_TTL: Record<Purpose, number> = { verify: DAY, reset: 3600000 };
/** The token goes after # so it never reaches a server log or another site's Referer header. */
const TOKEN_PAGE: Record<Purpose, string> = { verify: "/verify-email", reset: "/reset-password" };

/** A new one-time link for this purpose; earlier unused ones for the same purpose stop working. */
async function issueToken(userId: number, email: string, purpose: Purpose): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await tx(async () => {
    await run("DELETE FROM email_tokens WHERE (user_id = ? AND purpose = ?) OR expires_at < ?", userId, purpose, now());
    await run("INSERT INTO email_tokens (token_hash, user_id, purpose, email, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      hashToken(token), userId, purpose, email, new Date(Date.now() + TOKEN_TTL[purpose]).toISOString(), now());
  });
  return appLink(`${TOKEN_PAGE[purpose]}#${token}`);
}

/** Uses a token up: the row goes in the same statement that reads it, so two clicks can't both succeed. */
async function spendToken(token: string, purpose: Purpose): Promise<{ userId: number; email: string } | null> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const row = await one<{ user_id: number; email: string }>(
    "DELETE FROM email_tokens WHERE token_hash = ? AND purpose = ? AND expires_at > ? RETURNING user_id, email", hashToken(token), purpose, now());
  return row ? { userId: row.user_id, email: row.email } : null;
}

/** Emails a confirmation link. False if the email couldn't be sent. */
export async function sendVerification(user: { id: number; email: string }): Promise<boolean> {
  return notify(emails.verify(user.email, await issueToken(user.id, user.email, "verify")));
}

/** Confirms the address the link was sent to, if the account still has it. */
export async function verifyEmail(token: string): Promise<boolean> {
  const spent = await spendToken(token, "verify");
  if (!spent) return false;
  const changed = await run("UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ? AND lower(email) = lower(?)", now(), spent.userId, spent.email);
  if (changed) await audit(spent.userId, "email.verified", "user", spent.userId);
  return changed > 0;
}

/** Emails a reset link when the address has an account, and says nothing either way: the form can't reveal who has one. */
export async function requestPasswordReset(email: string): Promise<void> {
  const row = await one<{ id: number; email: string }>("SELECT id, email FROM users WHERE lower(email) = lower(?)", email);
  if (!row) return;
  await notify(emails.reset(row.email, await issueToken(row.id, row.email, "reset")));
  await audit(row.id, "password.reset_requested", "user", row.id);
}

/** Sets a new password from an emailed link. Opening the link proves the address, so it counts as confirmed too. */
export async function resetWithEmailToken(token: string, next: string): Promise<User | null> {
  const spent = await spendToken(token, "reset");
  if (!spent) return null;
  const hash = await hashPassword(next);
  await tx(async () => {
    await run("UPDATE users SET password_hash = ?, email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?", hash, now(), spent.userId);
    await run("DELETE FROM sessions WHERE user_id = ?", spent.userId);
    await audit(spent.userId, "password.reset", "user", spent.userId);
  });
  const row = await one<Row>("SELECT * FROM users WHERE id = ?", spent.userId);
  if (!row) return null;
  await notify(emails.passwordChanged(row.email as string));
  return toUser(row);
}

/* ---------- closing an account ---------- */

/**
 * Deletes the account and everything in it, stored files included, after checking the password. Every browser is
 * signed out (sessions go with the user row). The audit trail keeps the event, without the user.
 */
export async function deleteAccount(userId: number, password: string): Promise<boolean> {
  const row = await one<{ email: string }>("SELECT email FROM users WHERE id = ?", userId);
  if (!row || !(await checkPassword(userId, password))) return false;
  await deleteAllData(userId);
  await tx(async () => {
    await run("DELETE FROM users WHERE id = ?", userId);
    await audit(null, "account.deleted", "user", userId);
  });
  await notify(emails.accountDeleted(row.email));
  return true;
}
