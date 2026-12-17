import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";

/** Error tracking, from the real error hook to the admin list and the alert email. Real Postgres (PGlite, in memory); never touches data/. */
const dir = mkdtempSync(path.join(tmpdir(), "journal-errors-"));
process.env.APP_PGLITE_DIR = "memory://";
process.env.APP_STORAGE_DIR = path.join(dir, "storage");
process.env.APP_OUTBOX_DIR = path.join(dir, "outbox");
process.env.ADMIN_EMAILS = "boss@example.test";
process.env.NEXT_RUNTIME = "nodejs";
globalThis.fetch = async () => {
  throw new Error("offline"); // the market feeds the scheduled check refreshes
};

const g = globalThis as unknown as { __cookie: string | undefined };
const stub = (js: string) => ({ url: `data:text/javascript,${encodeURIComponent(js)}`, shortCircuit: true });
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "next/headers") return stub(`export async function cookies() { return { get: () => ({ value: globalThis.__cookie }), set() {}, delete() {} }; } export async function headers() { return new Headers(); }`);
    if (spec === "next/server") return stub(`export async function connection() {} export function after(fn) { return fn(); }`);
    return next(spec, ctx);
  },
});

const { closeDb, run } = await import("./db");
const A = await import("./auth");
const E = await import("./errors");
const { scheduledCheck } = await import("./status");
const { onRequestError } = await import("@/instrumentation");

const tokens: Record<string, string> = {};
before(async () => {
  for (const name of ["boss", "trader"]) {
    const u = (await A.createUser(`${name}@example.test`, "correct horse battery", "")) as { id: number };
    await run("UPDATE users SET email_verified_at = ? WHERE id = ?", new Date().toISOString(), u.id); // admins need a confirmed email
    tokens[name] = randomBytes(16).toString("hex");
    await run("INSERT INTO sessions (token_hash, user_id, created_at, expires_at, two_step_at) VALUES (?, ?, ?, ?, ?)", createHash("sha256").update(tokens[name]).digest("hex"), u.id, new Date().toISOString(), "2999-01-01", new Date().toISOString());
  }
});
after(async () => {
  await closeDb();
  rmSync(dir, { recursive: true, force: true });
});

const fail = (message: string, route = "/api/trades/[id]") =>
  onRequestError(Object.assign(new TypeError(message), { digest: "123456" }), { path: "/api/trades/7?secret=x", method: "GET", headers: {} }, { routerKind: "App Router", routePath: route, routeType: "route", renderSource: undefined, revalidateReason: undefined } as never);
const outbox = () => {
  const d = process.env.APP_OUTBOX_DIR!;
  return existsSync(d) ? readdirSync(d).sort().map((f) => JSON.parse(readFileSync(path.join(d, f), "utf8")) as { to: string; subject: string; text: string }) : [];
};
type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const route = async (p: string, method: "GET" | "PATCH", params: Record<string, string> = {}) => {
  const mod = (await import(`@/app/api/${p}/route`)) as Partial<Record<string, Handler>>;
  return mod[method]!(new Request(`http://localhost/api/${p}`, { method }), { params: Promise.resolve(params) });
};

describe("grouping", () => {
  test("the same error with different ids is one group, counted", async () => {
    const realError = console.error;
    console.error = () => {}; // the JSON log line is the hook's other job
    try {
      await fail("Trade 41 not found for account 0a1b2c3d4e");
      await fail("Trade 97 not found for account 9f8e7d6c5b");
      await fail("Something else broke");
    } finally {
      console.error = realError;
    }
    const { open } = await E.listErrors();
    assert.equal(open.length, 2);
    const trade = open.find((x) => x.message.startsWith("Trade"))!;
    assert.equal(trade.count, 2);
    assert.equal(trade.name, "TypeError");
    assert.equal(trade.route, "/api/trades/[id]", "the route pattern, never the path or its query string");
    assert.equal(trade.lastDigest, "123456");
  });
});

describe("alerts", () => {
  test("new errors are emailed once, again only when they grow tenfold", async () => {
    await scheduledCheck();
    const mail = outbox().filter((m) => /errors? to look at/.test(m.subject));
    assert.equal(mail.length, 1);
    assert.match(mail[0].subject, /2 errors to look at/);
    assert.match(mail[0].text, /New: TypeError on \/api\/trades\/\[id\]/);
    assert.match(mail[0].text, /admin\/errors/);

    await scheduledCheck();
    assert.equal(outbox().filter((m) => /errors? to look at/.test(m.subject)).length, 1, "nothing new: no email");

    const realError = console.error;
    console.error = () => {};
    try {
      for (let i = 0; i < 18; i++) await fail(`Trade ${i} not found for account abcdef1234`);
    } finally {
      console.error = realError;
    }
    await scheduledCheck();
    const again = outbox().filter((m) => /errors? to look at/.test(m.subject));
    assert.equal(again.length, 2);
    assert.match(again[1].text, /Now 20 times/);
  });
});

describe("admin", () => {
  test("only administrators see errors and mark them fixed; a fixed error that returns is new again", async () => {
    g.__cookie = tokens.trader;
    assert.equal((await route("admin/errors", "GET")).status, 403);
    g.__cookie = tokens.boss;
    const list = (await (await route("admin/errors", "GET")).json()) as Awaited<ReturnType<typeof E.listErrors>>;
    const id = list.open.find((x) => x.message.startsWith("Trade"))!.id;

    g.__cookie = tokens.trader;
    assert.equal((await route("admin/errors/[id]", "PATCH", { id: String(id) })).status, 403);
    g.__cookie = tokens.boss;
    assert.equal((await route("admin/errors/[id]", "PATCH", { id: String(id) })).status, 200);
    assert.equal((await route("admin/errors/[id]", "PATCH", { id: String(id) })).status, 404, "already fixed");
    assert.ok((await E.listErrors()).resolved.some((x) => x.id === id));

    const realError = console.error;
    console.error = () => {};
    try {
      await fail("Trade 5 not found for account 1234abcd99");
    } finally {
      console.error = realError;
    }
    const back = (await E.listErrors()).open.find((x) => x.id === id)!;
    assert.equal(back.count, 1, "counted from scratch");
    assert.equal((await E.errorsToReport()).groups.find((x) => x.id === id)?.isNew, true);
  });
});

describe("browser errors", () => {
  const report = async (body: unknown) => {
    const mod = (await import("@/app/api/errors/route")) as { POST: (req: Request) => Promise<Response> };
    return mod.POST(new Request("http://localhost/api/errors", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
  };

  test("a page path becomes a pattern, without its query", () => {
    assert.equal(E.pagePattern("/trades/41"), "/trades/[id]");
    assert.equal(E.pagePattern("/journal/3f2a9c1e-77aa-4b1c-9d00-aa11bb22cc33/notes?email=a@b.c#x"), "/journal/[id]/notes");
    assert.equal(E.pagePattern("/"), "/");
  });

  test("signed-in users report them, grouped apart from server errors, and can't flood the table", async () => {
    g.__cookie = undefined;
    assert.equal((await report({ name: "TypeError", message: "x is undefined", path: "/trades/41" })).status, 401);

    g.__cookie = tokens.trader;
    assert.equal((await report({ name: "TypeError", message: "x is undefined", path: "/trades/41?secret=1" })).status, 204);
    assert.equal((await report({ name: "TypeError", message: "x is undefined", path: "/trades/97" })).status, 204);
    assert.equal((await report({ name: "TypeError", message: "x".repeat(5000), path: "/" })).status, 422, "oversized report");
    const browser = (await E.listErrors()).open.filter((x) => x.kind === "browser");
    assert.equal(browser.length, 1);
    assert.equal(browser[0].route, "/trades/[id]");
    assert.equal(browser[0].count, 2);
    assert.equal(browser[0].lastDigest, null);

    for (let i = 0; i < 17; i++) await report({ name: "Error", message: `flood ${i}`, path: "/" });
    assert.equal((await report({ name: "Error", message: "one too many", path: "/" })).status, 429, "20 reports per 15 minutes");
  });
});

