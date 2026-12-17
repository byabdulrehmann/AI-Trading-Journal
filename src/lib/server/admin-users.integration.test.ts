import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import type { User } from "./auth";

/** The administrators' users list, through the real routes. Real Postgres (PGlite, in memory); never touches data/. */
const dir = mkdtempSync(path.join(tmpdir(), "journal-admin-users-"));
process.env.APP_PGLITE_DIR = "memory://";
process.env.APP_STORAGE_DIR = path.join(dir, "storage");
process.env.APP_OUTBOX_DIR = path.join(dir, "outbox");
process.env.ADMIN_EMAILS = "boss@example.test,other-boss@example.test";

const g = globalThis as unknown as { __cookie: string | undefined };
const stub = (js: string) => ({ url: `data:text/javascript,${encodeURIComponent(js)}`, shortCircuit: true });
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "next/headers") return stub(`export async function cookies() { return { get: () => ({ value: globalThis.__cookie }), set() {}, delete() {} }; } export async function headers() { return new Headers(); }`);
    if (spec === "next/server") return stub(`export async function connection() {} export function after(fn) { return fn(); }`);
    return next(spec, ctx);
  },
});

const { closeDb, one, run } = await import("./db");
const A = await import("./auth");
const { createToken, tokenOwner } = await import("./mt5/connector");

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
async function call(p: string, method: "GET" | "PATCH" | "DELETE", body?: unknown, params: Record<string, string> = {}) {
  const mod = (await import(`@/app/api/${p}/route`)) as Partial<Record<string, Handler>>;
  const res = await mod[method]!(new Request(`http://localhost/api/${p.replace("[id]", params.id ?? "")}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }), { params: Promise.resolve(params) });
  return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, unknown> };
}

const PASSWORD = "correct horse battery";
const sessions: Record<number, string> = {};
/** A session that passed two-step sign-in just now, as an administrator's must for admin rights (stamp: null for one that hasn't). */
async function signIn(id: number, stamp: string | null = new Date().toISOString()) {
  const token = randomBytes(16).toString("hex");
  await run("INSERT INTO sessions (token_hash, user_id, created_at, expires_at, two_step_at) VALUES (?, ?, ?, ?, ?)", createHash("sha256").update(token).digest("hex"), id, new Date().toISOString(), "2999-01-01", stamp);
  sessions[id] = token;
}
const as = (id: number) => (g.__cookie = sessions[id]);
const make = async (email: string) => {
  const u = (await A.createUser(email, PASSWORD, "")) as User;
  await run("UPDATE users SET email_verified_at = ? WHERE id = ?", new Date().toISOString(), u.id); // admins need a confirmed email
  await signIn(u.id);
  return u;
};

let boss: User, otherBoss: User, trader: User, other: User;
before(async () => {
  boss = await make("boss@example.test");
  otherBoss = await make("other-boss@example.test");
  trader = await make("trader@example.test");
  other = await make("other_trader@example.test");
});
after(async () => {
  await closeDb();
  rmSync(dir, { recursive: true, force: true });
});

describe("the users list", () => {
  test("is for administrators only", async () => {
    as(trader.id);
    assert.equal((await call("admin/users", "GET")).status, 403);
    assert.equal((await call("admin/users/[id]", "PATCH", { action: "suspend" }, { id: String(other.id) })).status, 403);
    assert.equal((await call("admin/users/[id]", "DELETE", { confirm: other.email }, { id: String(other.id) })).status, 403);
    assert.equal((await one<{ suspended_at: string | null }>("SELECT suspended_at FROM users WHERE id = ?", other.id))?.suspended_at, null);
  });

  test("an administrator's session that hasn't passed two-step sign-in, or passed it over 12 hours ago, has no admin rights", async () => {
    for (const stamp of [null, new Date(Date.now() - A.TWO_STEP_MS - 60000).toISOString()]) {
      await signIn(boss.id, stamp);
      as(boss.id);
      const res = await call("admin/users", "GET");
      assert.equal(res.status, 403);
      assert.equal(res.json.twoStep, "setup");
      assert.deepEqual(await A.currentUser().then((u) => [u?.isAdmin, u?.twoStep]), [false, "setup"]);
    }
    await signIn(boss.id);
    as(boss.id);
    assert.equal((await call("admin/users", "GET")).status, 200);
  });

  test("lists accounts with usage, and searches by email treating _ and % literally", async () => {
    as(boss.id);
    const all = (await call("admin/users", "GET")).json as { users: { email: string; trades: number; coachMessages: number }[]; total: number };
    assert.equal(all.total, 4);
    assert.deepEqual(Object.keys(all.users[0]).sort(), ["coachMessages", "createdAt", "email", "emailVerified", "id", "isAdmin", "lastSignInAt", "name", "suspendedAt", "trades"]);
    const mod = (await import("@/app/api/admin/users/route")) as { GET: (r: Request) => Promise<Response> };
    const search = async (q: string) => ((await (await mod.GET(new Request(`http://localhost/api/admin/users?q=${encodeURIComponent(q)}`))).json()) as { users: { email: string }[] }).users.map((u) => u.email);
    assert.deepEqual(await search("other_"), ["other_trader@example.test"]);
    assert.deepEqual(await search("%"), []);
  });
});

describe("suspending", () => {
  test("signs the account out, blocks sign-in and its connector, and lifting it restores access", async () => {
    const connector = await createToken(trader.id, "MT5");
    assert.ok(connector);
    as(boss.id);
    assert.equal((await call("admin/users/[id]", "PATCH", { action: "suspend" }, { id: String(trader.id) })).status, 200);

    as(trader.id);
    assert.equal(await A.currentUser(), null, "the old session no longer works");
    assert.equal((await A.authenticate(trader.email, PASSWORD))?.suspended, true, "sign-in sees the suspension");
    assert.equal(await tokenOwner(connector.token), null, "the MetaTrader connector is refused");
    const audit = await one<{ user_id: number; type: string }>("SELECT user_id, type FROM audit_events WHERE type = 'admin.user_suspended'");
    assert.deepEqual(audit, { user_id: boss.id, type: "admin.user_suspended" });

    as(boss.id);
    assert.equal((await call("admin/users/[id]", "PATCH", { action: "unsuspend" }, { id: String(trader.id) })).status, 200);
    assert.equal((await A.authenticate(trader.email, PASSWORD))?.suspended, false);
    assert.ok(await tokenOwner(connector.token));
  });

  test("never applies to yourself or another administrator", async () => {
    as(boss.id);
    assert.equal((await call("admin/users/[id]", "PATCH", { action: "suspend" }, { id: String(boss.id) })).status, 400);
    assert.equal((await call("admin/users/[id]", "PATCH", { action: "suspend" }, { id: String(otherBoss.id) })).status, 400);
    assert.equal((await call("admin/users/[id]", "DELETE", { confirm: otherBoss.email }, { id: String(otherBoss.id) })).status, 400);
  });
});

describe("deleting", () => {
  test("needs the account's email typed, then removes it and records who did it", async () => {
    as(boss.id);
    const id = { id: String(other.id) };
    assert.equal((await call("admin/users/[id]", "DELETE", { confirm: "wrong@example.test" }, id)).status, 400);
    assert.ok(await one("SELECT 1 FROM users WHERE id = ?", other.id), "still there after a wrong confirmation");
    assert.equal((await call("admin/users/[id]", "DELETE", { confirm: "OTHER_TRADER@example.test" }, id)).status, 200);
    assert.equal(await one("SELECT 1 FROM users WHERE id = ?", other.id), undefined);
    assert.ok(await one("SELECT 1 FROM audit_events WHERE type = 'admin.user_deleted' AND user_id = ? AND entity_id = ?", boss.id, String(other.id)));
    assert.equal((await call("admin/users/[id]", "DELETE", { confirm: other.email }, id)).status, 404);
  });
});

describe("admin activity", () => {
  test("is for administrators only, and lists their changes newest first without users' own events", async () => {
    await signIn(trader.id); // the suspension above signed them out
    as(trader.id);
    assert.equal((await call("admin/audit", "GET")).status, 403);

    as(boss.id);
    const { status, json } = await call("admin/audit", "GET");
    assert.equal(status, 200);
    const events = json.events as { id: number; by: string | null; action: string; target: string | null }[];
    assert.deepEqual(
      events.map((e) => [e.action, e.by, e.target]),
      [
        ["Deleted an account", "boss@example.test", null],
        ["Lifted a suspension", "boss@example.test", "trader@example.test"],
        ["Suspended an account", "boss@example.test", "trader@example.test"],
      ],
      "the deleted account is no longer named; sign-ins and new accounts aren't listed",
    );
    assert.equal(json.more, false);
    as(boss.id);
    for (const before of ["99999999999999", "-1", "abc"]) {
      const { GET } = await import("@/app/api/admin/audit/route");
      const r = await GET(new Request(`http://localhost/api/admin/audit?before=${before}`));
      assert.equal(r.status, 200, `?before=${before} is ignored, not an error`);
      assert.equal(((await r.json()) as { events: unknown[] }).events.length, 3);
    }
    assert.ok(await one("SELECT 1 FROM audit_events WHERE type IN ('user.created')"), "users' own events exist, just not here");
  });

  test("pages with before=<id>", async () => {
    const { adminActivity } = await import("./repo/audit");
    const first = await adminActivity(undefined, 2);
    assert.equal(first.events.length, 2);
    assert.equal(first.more, true);
    const rest = await adminActivity(first.events[1].id, 2);
    assert.deepEqual(rest.events.map((e) => e.action), ["Suspended an account"]);
    assert.equal(rest.more, false);
  });
});
