import "server-only";
import { isAdmin } from "../auth";
import { AsyncLocalStorage } from "node:async_hooks";
import { getSetting, one, putSetting, run } from "../db";
import { decrypt, encrypt } from "../crypto";
import { budgetReached } from "./usage";

/**
 * Which Anthropic key a request uses. Each account can keep its own key, encrypted with the same key that guards MT5
 * passwords and never sent back to the browser. Without one, the owner's key (ANTHROPIC_API_KEY) serves the owner,
 * and serves everyone else only while the owner shares it.
 * Free providers (Gemini, Groq) only ever use the account's own key, kept in ai_keys.
 */

const SHARE_KEY = "install:share-ai-key";
/**
 * The request being served: each provider's key ("anthropic", "gemini", "groq"), whose request it is, and whether the
 * site's shared Anthropic key pays for it (what the AI cost view counts).
 */
const store = new AsyncLocalStorage<{ key: (provider: string) => string | null; userId: number | null; sharedAnthropic: boolean; budgetStopped?: boolean }>();
export const FREE_KEY_PROVIDERS = ["gemini", "groq"] as const;
export type FreeKeyProvider = (typeof FREE_KEY_PROVIDERS)[number];

/** True unless the owner stopped sharing their key with accounts that have none of their own. */
export const sharingOwnerKey = async () => await getSetting(SHARE_KEY) !== "off";
export async function setSharingOwnerKey(share: boolean) {
  await putSetting(SHARE_KEY, share ? "on" : "off");
}

export const hasOwnKey = async (userId: number) => !!((await one("SELECT anthropic_key_cipher FROM users WHERE id = ?", userId)) as { anthropic_key_cipher: string | null } | undefined)?.anthropic_key_cipher;
export async function saveOwnKey(userId: number, key: string | null) {
  await run("UPDATE users SET anthropic_key_cipher = ? WHERE id = ?", key ? encrypt(key) : null, userId);
}

async function freeKey(userId: number, provider: string): Promise<string | null> {
  const row = (await one("SELECT key_cipher FROM ai_keys WHERE user_id = ? AND provider = ?", userId, provider)) as { key_cipher: string } | undefined;
  try {
    return row ? decrypt(row.key_cipher) : null;
  } catch {
    return null; // The master key changed: the user has to enter it again.
  }
}
export const hasFreeKey = async (userId: number, provider: FreeKeyProvider) => !!(await one("SELECT 1 FROM ai_keys WHERE user_id = ? AND provider = ?", userId, provider));
export async function saveFreeKey(userId: number, provider: FreeKeyProvider, key: string | null) {
  if (key) (await run("INSERT INTO ai_keys (user_id, provider, key_cipher) VALUES (?, ?, ?) ON CONFLICT (user_id, provider) DO UPDATE SET key_cipher = excluded.key_cipher", userId, provider, encrypt(key)));
  else (await run("DELETE FROM ai_keys WHERE user_id = ? AND provider = ?", userId, provider));
}

/**
 * The key for this user and whether it's their own. Null when they have none and can't use the site's shared key
 * (ANTHROPIC_API_KEY: administrators always, others when shared), or this month's AI budget is used up.
 */
type KeyRow = { email: string; email_verified_at: string | null; anthropic_key_cipher: string | null };

export async function keyFor(userId: number): Promise<{ key: string; own: boolean } | null> {
  const row = (await one("SELECT email, email_verified_at, anthropic_key_cipher FROM users WHERE id = ?", userId)) as KeyRow | undefined;
  if (!row) return null;
  if (row.anthropic_key_cipher) {
    try {
      return { key: decrypt(row.anthropic_key_cipher), own: true };
    } catch {
      return null; // The master key changed: the user has to enter theirs again.
    }
  }
  const shared = process.env.ANTHROPIC_API_KEY;
  return shared && (isAdmin(row.email, row.email_verified_at) || await sharingOwnerKey()) && !(await budgetReached()) ? { key: shared, own: false } : null;
}

/** Whether this account would be on the shared key but for this month's AI budget. */
export async function stoppedByBudget(userId: number): Promise<boolean> {
  const row = (await one("SELECT email, email_verified_at, anthropic_key_cipher FROM users WHERE id = ?", userId)) as KeyRow | undefined;
  return !!row && !row.anthropic_key_cipher && !!process.env.ANTHROPIC_API_KEY && (isAdmin(row.email, row.email_verified_at) || await sharingOwnerKey()) && await budgetReached();
}

/** Runs `fn` with this user's keys as the ones the providers see, through everything `fn` awaits or streams. Keys are read once, up front. */
export async function withAiKey<T>(userId: number, fn: () => T): Promise<T> {
  const anthropic = await keyFor(userId);
  const keys: Record<string, string | null> = { anthropic: anthropic?.key ?? null };
  for (const p of FREE_KEY_PROVIDERS) keys[p] = await freeKey(userId, p);
  const budgetStopped = !anthropic && (await stoppedByBudget(userId));
  return store.run({ key: (provider) => keys[provider] ?? null, userId, sharedAnthropic: !!anthropic && !anthropic.own, budgetStopped }, fn);
}
/** Runs `fn` with a given key for every provider, to check a key before it's saved. */
export const withGivenKey = <T>(key: string, fn: () => T): T => store.run({ key: () => key, userId: null, sharedAnthropic: false }, fn);
/** A provider's key for the request being served; null outside withAiKey or when the user has none. */
export const currentAiKey = (provider: string) => store.getStore()?.key(provider) ?? null;
/** Whether the request being served has no Anthropic key only because this month's AI budget is used up. */
export const aiBudgetStopped = () => !!store.getStore()?.budgetStopped;
/** Who the request being served is for, and whether the shared Anthropic key pays for it; null outside withAiKey. */
export const currentAiCaller = () => {
  const s = store.getStore();
  return s?.userId ? { userId: s.userId, sharedAnthropic: s.sharedAnthropic } : null;
};
