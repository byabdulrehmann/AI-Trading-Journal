import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, beforeEach, describe, test } from "node:test";

/** Real Postgres (PGlite, in memory); emails land as files in a temp outbox. Never touches data/. */
const dir = mkdtempSync(path.join(tmpdir(), "jarvis-accounts-"));
process.env.APP_PGLITE_DIR = "memory://";
process.env.APP_STORAGE_DIR = path.join(dir, "storage");
process.env.APP_OUTBOX_DIR = path.join(dir, "outbox");
process.env.ENCRYPTION_KEY = randomBytes(32).toString("base64");
process.env.ADMIN_EMAILS = " Boss@Example.test , other-admin@example.test";
process.env.SITE_URL = "https://app.example.test";

const { all, closeDb, one, run } = await import("./db");
const A = await import("./auth");
const J = await import("./repo/journal");
const { saveAttachment } = await import("./attachments");
const { TradeInput } = await import("@/lib/domain/types");

after(async () => {
  await closeDb();
  rmSync(dir, { recursive: true, force: true });
});

const PASSWORD = "correct horse battery";
type Sent = { to: string; subject: string; text: string };
const outbox = (): Sent[] => {
  const d = process.env.APP_OUTBOX_DIR!;
  return existsSync(d) ? readdirSync(d).sort().map((f) => JSON.parse(readFileSync(path.join(d, f), "utf8")) as Sent) : [];
};
beforeEach(() => rmSync(process.env.APP_OUTBOX_DIR!, { recursive: true, force: true }));
/** The token from the newest email's link, and the link itself. */
const lastLink = () => {
  const m = /(https:\/\/app\.example\.test\/[a-z-]+)#([A-Za-z0-9_-]+)/.exec(outbox().at(-1)?.text ?? "");
  assert.ok(m, "the email has a link with a token after #");
  return { page: m[1], token: m[2] };
};
let n = 0;
const newUser = async (email = `u${++n}@example.test`) => (await A.createUser(email, PASSWORD, "")) as Exclude<Awaited<ReturnType<typeof A.createUser>>, "taken">;

describe("administrators", () => {
  test("come from ADMIN_EMAILS, in any case, once the email is confirmed; nobody else is one, the first account included", async () => {
    const first = await newUser("first@example.test");
    const boss = await newUser("boss@example.test");
    assert.equal(first.isAdmin, false);
    assert.equal(boss.isAdmin, false, "not before the email is confirmed: whoever typed the address may not own it");
    const signIn = async (email: string) => (await A.authenticate(email, PASSWORD))!;
    assert.equal((await signIn("boss@example.test")).isAdmin, false);
    await A.sendVerification(boss);
    assert.equal(await A.verifyEmail(lastLink().token), true);
    // Confirmed: an administrator, but no rights until this session passes two-step sign-in (two-step.ts).
    assert.deepEqual(await signIn("boss@example.test").then((u) => [u.isAdmin, u.twoStep]), [false, "setup"]);
    await run("UPDATE users SET email_verified_at = ? WHERE id = ?", new Date().toISOString(), first.id);
    assert.deepEqual(await signIn("first@example.test").then((u) => [u.isAdmin, u.twoStep]), [false, null], "confirming doesn't make an unlisted address an admin");
    assert.equal(A.isAdminEmail("OTHER-ADMIN@example.test"), true);
    assert.equal(A.isAdminEmail("someone@example.test"), false);
  });
});

describe("confirming an email", () => {
  test("the link works once, for that account, and only as a confirmation link", async () => {
    const u = await newUser();
    assert.ok(await A.sendVerification(u));
    const { page, token } = lastLink();
    assert.equal(page, "https://app.example.test/verify-email");
    assert.equal(outbox().at(-1)!.to, u.email);
    assert.equal(await A.resetWithEmailToken(token, "a brand new password"), null, "not a reset link");
    assert.equal(await A.verifyEmail(token), true);
    assert.equal(await A.verifyEmail(token), false, "used up");
    assert.ok((await one<{ email_verified_at: string | null }>("SELECT email_verified_at FROM users WHERE id = ?", u.id))!.email_verified_at);
  });

  test("a newer link replaces the older one, and an expired or made-up one does nothing", async () => {
    const u = await newUser();
    await A.sendVerification(u);
    const old = lastLink().token;
    await A.sendVerification(u);
    const fresh = lastLink().token;
    assert.equal(await A.verifyEmail(old), false);
    await run("UPDATE email_tokens SET expires_at = '2000-01-01T00:00:00.000Z' WHERE user_id = ?", u.id);
    assert.equal(await A.verifyEmail(fresh), false);
    assert.equal(await A.verifyEmail("not-a-real-token-at-all-xxxxxxxx"), false);
    assert.equal(await A.verifyEmail("../../etc"), false);
  });
});

describe("resetting a password by email", () => {
  test("an unknown address gets no email, and the caller can't tell", async () => {
    await A.requestPasswordReset("nobody@example.test");
    assert.equal(outbox().length, 0);
  });

  test("the link sets a new password once, signs everything out, confirms the email and says so", async () => {
    const u = await newUser();
    await run("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ('x', ?, '2026-01-01', '2099-01-01')", u.id);
    await A.requestPasswordReset(u.email.toUpperCase());
    const { page, token } = lastLink();
    assert.equal(page, "https://app.example.test/reset-password");
    const reset = await A.resetWithEmailToken(token, "a brand new password");
    assert.equal(reset?.id, u.id);
    assert.equal(reset?.emailVerified, true);
    assert.equal(await A.authenticate(u.email, "a brand new password").then((x) => x?.id), u.id);
    assert.equal(await A.authenticate(u.email, PASSWORD), null);
    assert.equal((await all("SELECT 1 FROM sessions WHERE user_id = ?", u.id)).length, 0);
    assert.match(outbox().at(-1)!.subject, /password was changed/);
    assert.equal(await A.resetWithEmailToken(token, "another new password"), null, "used up");
    assert.equal(await A.verifyEmail(token), false, "not a confirmation link");
  });

  test("an hour later the link is dead, and changing the password kills an unused one", async () => {
    const u = await newUser();
    await A.requestPasswordReset(u.email);
    await run("UPDATE email_tokens SET expires_at = ? WHERE user_id = ?", new Date(Date.now() - 1000).toISOString(), u.id);
    assert.equal(await A.resetWithEmailToken(lastLink().token, "a brand new password"), null);
    await A.requestPasswordReset(u.email);
    const { token } = lastLink();
    assert.ok(await A.changePassword(u.id, PASSWORD, "changed in settings"));
    assert.equal(await A.resetWithEmailToken(token, "a brand new password"), null);
  });
});

describe("deleting an account", () => {
  test("needs the password, then removes its rows, files and sign-in, and nobody else's", async () => {
    const u = await newUser();
    const keep = await newUser();
    const account = (await J.createAccount(u.id, { name: "Main", broker: "", currency: "USD", startingBalance: 0 })).id;
    const trade = await J.createTrade(u.id, TradeInput.parse({ accountId: account, symbol: "EURUSD", side: "long", openedAt: "2026-02-01T09:00:00.000Z", entryPrice: 1.1, quantity: 1, multiplier: 100000 }));
    await saveAttachment(u.id, trade.id, { kind: "chart", filename: "a.png", bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]) });
    const files = () => readdirSync(path.join(process.env.APP_STORAGE_DIR!, "attachments")).length;
    assert.equal(files(), 1);
    await J.createAccount(keep.id, { name: "Theirs", broker: "", currency: "USD", startingBalance: 0 });

    assert.equal(await A.deleteAccount(u.id, "wrong password"), false);
    assert.ok(await one("SELECT 1 FROM users WHERE id = ?", u.id), "nothing happens on a wrong password");

    assert.equal(await A.deleteAccount(u.id, PASSWORD), true);
    assert.equal(await one("SELECT 1 FROM users WHERE id = ?", u.id), undefined);
    for (const table of ["accounts", "trades", "attachments", "sessions", "email_tokens", "known_browsers"])
      assert.equal((await all(`SELECT 1 FROM ${table} WHERE user_id = ?`, u.id)).length, 0, table);
    assert.equal(files(), 0);
    assert.equal(await A.authenticate(u.email, PASSWORD), null);
    assert.equal((await J.listAccounts(keep.id)).length, 1);
    assert.ok(await one("SELECT 1 FROM audit_events WHERE type = 'account.deleted' AND user_id IS NULL AND entity_id = ?", String(u.id)));
    assert.match(outbox().at(-1)!.subject, /account was deleted/);
    assert.notEqual(await A.createUser(u.email, PASSWORD, ""), "taken", "the email can sign up again");
  });
});

describe("the browser label in a sign-in alert", () => {
  test("names the browser and system, and never echoes the raw string", () => {
    assert.equal(A.browserLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36"), "Chrome on Windows");
    assert.equal(A.browserLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15"), "Safari on macOS");
    assert.equal(A.browserLabel("Mozilla/5.0 (Windows NT 10.0) Chrome/130.0 Safari/537.36 Edg/130.0"), "Edge on Windows");
    assert.equal(A.browserLabel("<script>alert(1)</script>"), "A browser");
  });
});
