import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

/**
 * Every kind of record a user owns, reached by its id through the real routes as a second user: each attempt is
 * refused, and the owner still has everything afterwards. Trades, attachments, imports and accounts are covered the
 * same way, through the browser, in e2e/isolation.spec.ts.
 */
const dir = mkdtempSync(path.join(tmpdir(), "journal-isolation-"));
process.env.APP_PGLITE_DIR = "memory://";
process.env.APP_STORAGE_DIR = path.join(dir, "storage");
process.env.APP_FAKE_MARKET_DATA = "1";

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
const { createUser } = await import("./auth");
const { createAccount } = await import("./repo/journal");

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Module = Partial<Record<"GET" | "POST" | "PUT" | "PATCH" | "DELETE", Handler>>;
const route = async (p: string) => (await import(`@/app/api/${p}/route`)) as Module;

let owner = 0;
let intruder = 0;
const sessions: Record<number, string> = {};

async function signIn(id: number) {
  const token = randomBytes(16).toString("hex");
  const hash = createHash("sha256").update(token).digest("hex");
  await run("INSERT INTO sessions (token_hash, user_id, created_at, expires_at, two_step_at) VALUES (?, ?, ?, ?, ?)", hash, id, new Date().toISOString(), "2999-01-01", new Date().toISOString());
  sessions[id] = token;
}
const as = (id: number) => (g.__cookie = sessions[id]);

async function call(p: string, method: keyof Module, body?: unknown, params: Record<string, string> = {}) {
  const handler = (await route(p))[method];
  assert.ok(handler, `${method} ${p} exists`);
  const req = new Request(`http://localhost/api/${p}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const res = await handler(req, { params: Promise.resolve(params) });
  return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, unknown> | null };
}

/** The id of what a create call returned, wherever the route put it. */
function idIn(v: unknown): number {
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (typeof o.id === "number") return o.id;
    for (const x of Object.values(o)) {
      const found = idIn(x);
      if (found) return found;
    }
  }
  return 0;
}

async function create(p: string, body: unknown) {
  const r = await call(p, "POST", body);
  assert.ok(r.status === 200 || r.status === 201, `POST ${p}: ${r.status} ${JSON.stringify(r.json)}`);
  const id = idIn(r.json);
  assert.ok(id > 0, `POST ${p} returned an id: ${JSON.stringify(r.json)}`);
  return id;
}

before(async () => {
  owner = ((await createUser("owner@example.test", "correct horse battery", "Owner")) as { id: number }).id;
  intruder = ((await createUser("intruder@example.test", "another long passphrase", "Intruder")) as { id: number }).id;
  await signIn(owner);
  await signIn(intruder);
});
after(async () => {
  await closeDb();
  rmSync(dir, { recursive: true, force: true });
});

test("a second user can't read, change or delete anything of the first user's by its id", async () => {
  as(owner);
  const account = (await createAccount(owner, { name: "Main", broker: "", currency: "USD", startingBalance: 10000 })).id;
  const ids = {
    note: await create("notes", { title: "Private plan", body: "mine" }),
    folder: await create("notes/folders", { name: "Mine" }),
    template: await create("notes/templates", { name: "Mine", body: "x" }),
    playbook: await create("playbooks", { name: "Breakout", rules: [{ group: "Risk", text: "One percent" }] }),
    challenge: await create("challenges", { accountId: account, name: "Phase 1", startDate: "2026-12-01", accountSize: 10000 }),
    expense: await create("expenses", { date: "2026-12-01", kind: "fee", amount: 100, currency: "USD" }),
    goal: await create("goals", { kind: "net_pnl", period: "week", target: 500 }),
    routine: await create("routine", { label: "Check the calendar" }),
    missed: await create("missed", { symbol: "EURUSD", side: "long", at: "2026-12-01T09:00:00.000Z", entryPrice: 1.1 }),
    tagRule: await create("tag-rules", { tag: "longs", conditions: [{ field: "side", op: "is", value: "long" }] }),
    memory: await create("jarvis/memories", { kind: "rule", content: "Never trade the open" }),
    connector: await create("connectors", { label: "Office PC" }),
    backtest: await create("backtests", { name: "Test", symbol: "EURUSD", timeframe: "H1", start: "2026-11-01T00:00:00.000Z", end: "2026-11-03T00:00:00.000Z", startingBalance: 10000 }),
  };
  await call("events", "POST", { at: "2026-12-01T13:30:00.000Z", currency: "USD", title: "Mine", impact: "high" });
  const event = ((await call("events", "GET")).json!.events as { id: number; title: string }[]).find((e) => e.title === "Mine")!.id;

  as(intruder);
  const attempts: [string, keyof Module, unknown?][] = [
    [`notes/[id]:${ids.note}`, "GET"], [`notes/[id]:${ids.note}`, "PATCH", { title: "Taken" }], [`notes/[id]:${ids.note}`, "POST", {}], [`notes/[id]:${ids.note}`, "DELETE"],
    [`notes/folders/[id]:${ids.folder}`, "PATCH", { name: "Taken" }], [`notes/folders/[id]:${ids.folder}`, "DELETE"],
    [`notes/templates/[id]:${ids.template}`, "DELETE"],
    [`playbooks/[id]:${ids.playbook}`, "PATCH", { name: "Taken" }], [`playbooks/[id]:${ids.playbook}`, "DELETE"],
    [`challenges/[id]:${ids.challenge}`, "PUT", { archived: true }], [`challenges/[id]:${ids.challenge}`, "DELETE"],
    [`expenses/[id]:${ids.expense}`, "DELETE"],
    [`goals/[id]:${ids.goal}`, "DELETE"],
    [`routine/[id]:${ids.routine}`, "PATCH", { archived: true }],
    [`missed/[id]:${ids.missed}`, "DELETE"],
    [`tag-rules/[id]:${ids.tagRule}`, "DELETE"],
    [`jarvis/memories/[id]:${ids.memory}`, "PATCH", { content: "Taken over" }], [`jarvis/memories/[id]:${ids.memory}`, "DELETE"],
    [`connectors/[id]:${ids.connector}`, "DELETE"],
    [`backtests/[id]:${ids.backtest}`, "GET"], [`backtests/[id]:${ids.backtest}`, "DELETE"],
    [`backtests/[id]/step:${ids.backtest}`, "POST", { bars: 1 }], [`backtests/[id]/orders:${ids.backtest}`, "POST", { side: "long", quantity: 1 }], [`backtests/[id]/close:${ids.backtest}`, "POST", {}],
    [`events/[id]:${event}`, "DELETE"],
  ];
  const allowed: string[] = [];
  for (const [target, method, body] of attempts) {
    const [p, id] = target.split(":");
    const r = await call(p, method, body, { id });
    // Refused, or (for a delete) nothing of theirs matched. Never a success that touched the owner's row.
    if (r.status < 400 && !(method === "DELETE" && (r.json?.removed === 0 || r.json?.deleted === 0 || r.json?.changed === 0))) allowed.push(`${method} ${p} ${r.status} ${JSON.stringify(r.json)}`);
  }
  assert.deepEqual(allowed, []);
  // A tick on someone else's routine step is refused too.
  assert.ok((await call("routine/checks", "PUT", { date: "2026-12-01", itemId: ids.routine, checked: true })).status >= 400);

  // The owner still has every one of them, unchanged.
  as(owner);
  assert.equal(((await call("notes/[id]", "GET", undefined, { id: String(ids.note) })).json!.note as { title: string }).title, "Private plan");
  const notes = (await call("notes", "GET")).json!;
  assert.ok(JSON.stringify(notes.folders).includes('"Mine"') && JSON.stringify(notes.templates).includes('"Mine"'));
  assert.ok(JSON.stringify((await call("playbooks", "GET")).json).includes("Breakout"));
  assert.ok(JSON.stringify((await call("challenges", "GET")).json).includes("Phase 1"));
  assert.equal(((await call("expenses", "GET")).json!.expenses as unknown[]).length, 1);
  assert.ok(JSON.stringify((await call("progress", "GET")).json).includes(`"id":${ids.goal}`));
  assert.ok(JSON.stringify((await call("routine", "GET")).json).includes("Check the calendar"));
  assert.equal(((await call("missed", "GET")).json!.missed as unknown[]).length, 1);
  assert.equal(((await call("tag-rules", "GET")).json!.rules as unknown[]).length, 1);
  assert.ok(JSON.stringify((await call("jarvis/memories", "GET")).json).includes("Never trade the open"));
  assert.equal(((await call("connectors", "GET")).json!.tokens as unknown[]).length, 1);
  assert.equal((await call("backtests/[id]", "GET", undefined, { id: String(ids.backtest) })).status, 200);
  assert.ok(((await call("events", "GET")).json!.events as { id: number }[]).some((e) => e.id === event));
});
