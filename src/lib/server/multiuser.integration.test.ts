import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";

/** Real Postgres (PGlite, in memory), and a throwaway encryption key. Never touches data/ or the real key. */
process.env.APP_PGLITE_DIR = "memory://";
process.env.APP_STORAGE_DIR = mkdtempSync(path.join(tmpdir(), "jarvis-multi-"));
process.env.ENCRYPTION_KEY = randomBytes(32).toString("base64");
process.env.ADMIN_EMAILS = "Owner@Example.test";

const { createUser } = await import("./auth");
const { currentAiKey, hasFreeKey, keyFor, saveFreeKey, saveOwnKey, setSharingOwnerKey, withAiKey } = await import("./ai/key");

const { one, run } = await import("./db");

const owner = (await createUser("owner@example.test", "correct horse battery", "Owner")) as { id: number };
await run("UPDATE users SET email_verified_at = ? WHERE id = ?", new Date().toISOString(), owner.id); // admins need a confirmed email
const other = (await createUser("other@example.test", "correct horse battery", "Other")) as { id: number };

describe("whose Anthropic key a request uses", () => {
  test("the site's key serves administrators, and everyone else only while it's shared", async () => {
    process.env.ANTHROPIC_API_KEY = "sk-ant-owner";
    assert.deepEqual(await keyFor(owner.id), { key: "sk-ant-owner", own: false });
    assert.deepEqual(await keyFor(other.id), { key: "sk-ant-owner", own: false });
    await setSharingOwnerKey(false);
    assert.equal(await keyFor(other.id), null);
    assert.deepEqual(await keyFor(owner.id), { key: "sk-ant-owner", own: false });
    await setSharingOwnerKey(true);
  });

  test("an account's own key wins, is stored encrypted, and removing it falls back", async () => {
    await saveOwnKey(other.id, "sk-ant-their-own");
    assert.deepEqual(await keyFor(other.id), { key: "sk-ant-their-own", own: true });
    const stored = ((await one("SELECT anthropic_key_cipher FROM users WHERE id = ?", other.id)) as { anthropic_key_cipher: string }).anthropic_key_cipher;
    assert.ok(!stored.includes("their-own"), "not readable in the database");
    await saveOwnKey(other.id, null);
    assert.deepEqual(await keyFor(other.id), { key: "sk-ant-owner", own: false });
  });

  test("the key follows the request through awaits, and is gone outside it", async () => {
    await saveOwnKey(other.id, "sk-ant-their-own");
    const seen = await withAiKey(other.id, async () => {
      await new Promise((r) => setTimeout(r, 5));
      return currentAiKey("anthropic");
    });
    assert.equal(seen, "sk-ant-their-own");
    assert.equal(currentAiKey("anthropic"), null);
    delete process.env.ANTHROPIC_API_KEY;
    await saveOwnKey(other.id, null);
    assert.equal(await withAiKey(other.id, () => currentAiKey("anthropic")), null, "no key anywhere: demo mode");
  });

  test("free providers use only the account's own key, encrypted, per provider and per account", async () => {
    await saveFreeKey(other.id, "groq", "gsk_their-groq-key");
    assert.equal(await withAiKey(other.id, () => currentAiKey("groq")), "gsk_their-groq-key");
    assert.equal(await withAiKey(other.id, () => currentAiKey("gemini")), null, "one provider's key isn't another's");
    assert.equal(await withAiKey(owner.id, () => currentAiKey("groq")), null, "never shared, not even by the owner");
    const stored = ((await one("SELECT key_cipher FROM ai_keys WHERE user_id = ?", other.id)) as { key_cipher: string }).key_cipher;
    assert.ok(!stored.includes("their-groq"), "not readable in the database");
    await saveFreeKey(other.id, "groq", null);
    assert.equal(await hasFreeKey(other.id, "groq"), false);
  });
});

