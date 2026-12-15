import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { all, insert, now, one, run, tx } from "../db";
import { audit } from "../repo/audit";
import { createAccount } from "../repo/journal";
import { storeBrokerBars } from "../market/user-bars";
import { applyPayload, ensureConnection, findAccountId, finishJob, startJob, type ApplyResult } from "../repo/mt5";
import type { IngestBody } from "./payload";
import type { z } from "zod";

/**
 * Connector tokens: what the MT5 connector in the user's terminal sends instead of any MT5 password. Each belongs to
 * one user, is shown once, is stored only as a hash, and stops working the moment it's revoked.
 */

const PREFIX = "mt5c_";
const hash = (token: string) => createHash("sha256").update(token).digest("hex");
/** Ten tokens per account is plenty for several terminals; more is a sign of something wrong. */
const MAX_LIVE = 10;

export interface ConnectorToken {
  id: number;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export async function listTokens(userId: number): Promise<ConnectorToken[]> {
  return (await all<{ id: number; label: string; created_at: string; last_used_at: string | null }>(
    "SELECT id, label, created_at, last_used_at FROM connector_tokens WHERE user_id = ? AND revoked_at IS NULL ORDER BY id DESC", userId,
  )).map((r) => ({ id: r.id, label: r.label, createdAt: r.created_at, lastUsedAt: r.last_used_at }));
}

/** A new token. The plain value is returned here and nowhere else, ever. */
export async function createToken(userId: number, label: string): Promise<{ token: string; id: number } | null> {
  if ((await listTokens(userId)).length >= MAX_LIVE) return null;
  const token = `${PREFIX}${randomBytes(32).toString("base64url")}`;
  const id = await insert("INSERT INTO connector_tokens (user_id, token_hash, label, created_at) VALUES (?, ?, ?, ?)", userId, hash(token), label, now());
  await audit(userId, "connector.token_created", "connector_token", id);
  return { token, id };
}

export async function revokeToken(userId: number, id: number): Promise<boolean> {
  const done = (await run("UPDATE connector_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL", now(), id, userId)) > 0;
  if (done) await audit(userId, "connector.token_revoked", "connector_token", id);
  return done;
}

/** The live token's owner, or null. A malformed value isn't even looked up. */
export async function tokenOwner(token: string): Promise<{ tokenId: number; userId: number } | null> {
  if (!token.startsWith(PREFIX) || token.length > 100) return null;
  const r = await one<{ id: number; user_id: number }>("SELECT t.id, t.user_id FROM connector_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ? AND t.revoked_at IS NULL AND u.suspended_at IS NULL", hash(token));
  return r ? { tokenId: r.id, userId: r.user_id } : null;
}

/**
 * One batch from the connector: the account (made the first time it reports), what's open, and history. The same
 * batch twice changes nothing. Only the token's own user's accounts are ever touched.
 */
export async function ingest(userId: number, tokenId: number, body: z.output<typeof IngestBody>): Promise<ApplyResult & { accountId: number; barsKept: number }> {
  const { payload, server } = body;
  const login = String(payload.account.login);
  const at = now();
  return tx(async () => {
    let accountId = await findAccountId(userId, login, server);
    if (!accountId) {
      const a = payload.account;
      accountId = (await createAccount(userId, { name: `${a.company || server} ${login}`, broker: a.company, currency: a.currency, startingBalance: 0 }, { source: "mt5" })).id;
      await audit(userId, "mt5.connected", "account", accountId);
    }
    await ensureConnection(accountId, login, server);
    const job = await startJob(accountId, at);
    const applied = await applyPayload(userId, accountId, payload, at);
    // The broker's daily prices for the Market page: this user's only, never shared.
    const barsKept = payload.bars?.length ? await storeBrokerBars(userId, payload.bars) : 0;
    await finishJob(job, accountId, "ok", applied, applied.note);
    await run("UPDATE connector_tokens SET last_used_at = ? WHERE id = ?", at, tokenId);
    return { ...applied, accountId, barsKept };
  });
}
