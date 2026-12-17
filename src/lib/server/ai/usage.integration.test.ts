import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";

/**
 * The AI cost view: what the shared Anthropic key spends, recorded from the real Anthropic provider with a recorded-shape
 * stream in place of the network. Real Postgres (PGlite, in memory); never touches data/.
 */
const dir = mkdtempSync(path.join(tmpdir(), "journal-ai-usage-"));
process.env.APP_PGLITE_DIR = "memory://";
process.env.APP_STORAGE_DIR = path.join(dir, "storage");
process.env.APP_OUTBOX_DIR = path.join(dir, "outbox");
process.env.ADMIN_EMAILS = "boss@example.test";
process.env.ANTHROPIC_API_KEY = "sk-ant-shared-test-key";

// One Claude reply as Anthropic streams it: input counted at the start, output in the final delta.
const sse = (events: object[]) => events.map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
const REPLY = sse([
  { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 1, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 } } },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hold your stops." } },
  { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 500 } },
  { type: "message_stop" },
]);
globalThis.fetch = async () => new Response(REPLY, { headers: { "content-type": "text/event-stream" } });

const g = globalThis as unknown as { __cookie: string | undefined };
const stub = (js: string) => ({ url: `data:text/javascript,${encodeURIComponent(js)}`, shortCircuit: true });
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "next/headers") return stub(`export async function cookies() { return { get: () => ({ value: globalThis.__cookie }), set() {}, delete() {} }; } export async function headers() { return new Headers(); }`);
    if (spec === "next/server") return stub(`export async function connection() {} export function after(fn) { return fn(); }`);
    if (spec === "server-only") return stub("");
    return next(spec, ctx);
  },
});

const { all, closeDb, run } = await import("../db");
const A = await import("../auth");
const { keyFor, saveOwnKey, stoppedByBudget, withAiKey } = await import("./key");
const { anthropicProvider } = await import("./providers/anthropic");
const { budgetReached, budgetToReport, costReport, estimateCost, getBudget, getLimits, DEFAULT_LIMITS } = await import("./usage");
const { scheduledCheck } = await import("../status");
const { deleteUser } = await import("../admin-users");

const ids: Record<string, number> = {};
const tokens: Record<string, string> = {};
before(async () => {
  for (const name of ["boss", "trader", "ownkey"]) {
    const u = (await A.createUser(`${name}@example.test`, "correct horse battery", "")) as { id: number };
    await run("UPDATE users SET email_verified_at = ? WHERE id = ?", new Date().toISOString(), u.id); // admins need a confirmed email
    ids[name] = u.id;
    tokens[name] = randomBytes(16).toString("hex");
    await run("INSERT INTO sessions (token_hash, user_id, created_at, expires_at, two_step_at) VALUES (?, ?, ?, ?, ?)", createHash("sha256").update(tokens[name]).digest("hex"), u.id, new Date().toISOString(), "2999-01-01", new Date().toISOString());
  }
  await saveOwnKey(ids.ownkey, "sk-ant-their-own-key");
});
after(async () => {
  await closeDb();
  rmSync(dir, { recursive: true, force: true });
});

const ask = (userId: number) =>
  withAiKey(userId, async () => {
    let text = "";
    for await (const chunk of anthropicProvider.stream({ model: "claude-opus-5-5", system: "s", messages: [{ role: "user", content: "hi" }], context: undefined as never, signal: new AbortController().signal })) text += chunk;
    return text;
  });

describe("estimated cost", () => {
  test("follows the list price, cache reads included", () => {
    assert.equal(estimateCost("claude-opus-5-5", { input_tokens: 1e6, output_tokens: 1e6 }), 24);
    assert.equal(estimateCost("claude-sonnet-5-5", { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1e6, cache_creation_input_tokens: 1e6 }), 0.1 + 2.5);
    assert.equal(estimateCost("claude-haiku-4-5-20251001", { input_tokens: 1e6, output_tokens: 0 }), 1, "a dated id uses its family's price");
    assert.equal(estimateCost("claude-haiku-5-5", { input_tokens: 200_000, output_tokens: 0 }), 0.1, "over 100K tokens Haiku 5.5 costs five times as much");
    assert.equal(estimateCost("some-new-model", { input_tokens: 1, output_tokens: 1 }), null);
  });
});

describe("recording", () => {
  test("only shared-key requests are recorded, with tokens and cost", async () => {
    assert.equal(await ask(ids.trader), "Hold your stops.");
    assert.equal(await ask(ids.ownkey), "Hold your stops.", "own key: the user pays, nothing recorded");
    const rows = await all<{ user_id: number; model: string; input_tokens: number; output_tokens: number; cache_read_tokens: number; cost_usd: number }>("SELECT * FROM ai_usage");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].user_id, ids.trader);
    assert.equal(rows[0].input_tokens, 1000);
    assert.equal(rows[0].output_tokens, 500, "the final count, not the first");
    assert.equal(rows[0].cache_read_tokens, 2000);
    assert.ok(Math.abs(rows[0].cost_usd - (1000 * 4 + 2000 * 0.2 + 500 * 20) / 1e6) < 1e-12);
  });

  test("the report is for administrators only, and totals this month", async () => {
    await ask(ids.boss);
    const route = (await import("@/app/api/admin/ai-cost/route")) as { GET: () => Promise<Response> };
    g.__cookie = tokens.trader;
    assert.equal((await route.GET()).status, 403);
    g.__cookie = tokens.boss;
    const res = await route.GET();
    assert.equal(res.status, 200);
    const r = (await res.json()) as Awaited<ReturnType<typeof costReport>>;
    assert.equal(r.thisMonth.requests, 2);
    assert.equal(r.thisMonth.inputTokens, 6000, "input counts cache reads too");
    assert.equal(r.users.length, 2);
    assert.equal(r.models[0].model, "claude-opus-5-5");
    assert.equal(r.days.length, 1);
    assert.equal(r.lastMonth.requests, 0);
  });

  test("deleting an account keeps its cost but not who it was", async () => {
    const before = (await costReport()).thisMonth.costUsd;
    assert.equal((await deleteUser(ids.boss, ids.trader, "trader@example.test")).ok, true);
    const r = await costReport();
    assert.equal(r.thisMonth.costUsd, before);
    assert.ok(r.users.some((u) => u.userId === null && u.email === null));
  });
});

describe("monthly budget", () => {
  const put = async (budgetUsd: unknown) => {
    const route = (await import("@/app/api/admin/ai-cost/route")) as { PUT: (req: Request) => Promise<Response> };
    return route.PUT(new Request("http://localhost/api/admin/ai-cost", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ budgetUsd }) }));
  };
  const budgetMail = () => {
    const d = process.env.APP_OUTBOX_DIR!;
    return existsSync(d) ? readdirSync(d).sort().map((f) => JSON.parse(readFileSync(path.join(d, f), "utf8")) as { to: string; subject: string; text: string }).filter((m) => /budget/.test(m.subject)) : [];
  };

  test("only administrators set it, and it must be a positive amount", async () => {
    g.__cookie = tokens.ownkey;
    assert.equal((await put(10)).status, 403);
    g.__cookie = tokens.boss;
    assert.equal((await put(0)).status, 422);
    assert.equal((await put(-5)).status, 422);
    assert.equal((await put("10")).status, 422);
    assert.equal((await put(12.345)).status, 200);
    assert.equal(await getBudget(), 12.35, "kept to the cent");
    assert.equal((await put(null)).status, 200);
    assert.equal(await getBudget(), null);
  });

  test("emails at 80% and again at 100%, once each a month", async () => {
    // A realistic month so far: $9 already spent, then a $10 budget, so 90% is used.
    await run("INSERT INTO ai_usage (user_id, model, input_tokens, output_tokens, cost_usd, created_at) VALUES (?, 'claude-opus-5-5', 1, 1, 9, ?)", ids.boss, new Date().toISOString());
    g.__cookie = tokens.boss;
    await put(10);
    assert.equal((await budgetToReport())?.level, 0.8);

    await scheduledCheck();
    let mail = budgetMail();
    assert.equal(mail.length, 1);
    assert.equal(mail[0].to, "boss@example.test");
    assert.match(mail[0].subject, /used 80% of this month's budget/);
    assert.match(mail[0].text, /admin\/ai-cost/);
    await scheduledCheck();
    assert.equal(budgetMail().length, 1, "80% is reported once");

    await ask(ids.boss);
    await run("INSERT INTO ai_usage (user_id, model, input_tokens, output_tokens, cost_usd, created_at) VALUES (?, 'claude-opus-5-5', 1, 1, 1, ?)", ids.boss, new Date().toISOString()); // now over
    assert.ok((await costReport()).thisMonth.costUsd >= (await getBudget())!);
    await scheduledCheck();
    mail = budgetMail();
    assert.equal(mail.length, 2);
    assert.match(mail[1].subject, /paused: this month's budget is used/);
    await scheduledCheck();
    assert.equal(budgetMail().length, 2, "100% is reported once");

    const nextMonth = new Date(Date.now() + 40 * 86_400_000);
    assert.equal(await budgetToReport(nextMonth), null, "a new month starts from nothing spent");
  });

  test("once it's used, the shared key pauses for everyone on it until next month or a higher budget", async () => {
    assert.ok((await costReport()).thisMonth.costUsd >= (await getBudget())!, "the test above left this month over budget");
    assert.equal(await keyFor(ids.boss), null, "administrators included");
    assert.equal(await stoppedByBudget(ids.boss), true);
    const before = (await all("SELECT 1 FROM ai_usage")).length;
    await assert.rejects(ask(ids.boss), /reached this month's budget/, "says why, not just 'no key'");
    assert.equal((await all("SELECT 1 FROM ai_usage")).length, before, "nothing more is spent");

    assert.deepEqual(await keyFor(ids.ownkey), { key: "sk-ant-their-own-key", own: true }, "an account's own key keeps working");
    assert.equal(await stoppedByBudget(ids.ownkey), false);

    g.__cookie = tokens.boss;
    const keyRoute = (await import("@/app/api/jarvis/key/route")) as { GET: () => Promise<Response> };
    assert.equal(((await (await keyRoute.GET()).json()) as { using: string }).using, "paused");

    assert.equal(await budgetReached(new Date(Date.now() + 40 * 86_400_000)), false, "next month starts again");
    assert.equal((await put(1000)).status, 200);
    assert.equal((await keyFor(ids.boss))?.own, false, "a higher budget restarts it at once");
    assert.equal(await ask(ids.boss), "Hold your stops.");
  });
});

describe("message limits", () => {
  const putLimits = async (limits: unknown) => {
    const route = (await import("@/app/api/admin/ai-limits/route")) as { PUT: (req: Request) => Promise<Response> };
    return route.PUT(new Request("http://localhost/api/admin/ai-limits", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(limits) }));
  };
  const chat = async (cookie: string) => {
    g.__cookie = cookie;
    const route = (await import("@/app/api/jarvis/chat/route")) as { POST: (req: Request) => Promise<Response> };
    const res = await route.POST(new Request("http://localhost/api/jarvis/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: "How did my week go?" }) }));
    await res.text(); // let the reply finish, so the next message isn't refused as "still answering"
    return res.status;
  };

  test("start at 30 a minute and 500 a day; only administrators change them, within sensible bounds", async () => {
    assert.deepEqual(await getLimits(), DEFAULT_LIMITS);
    g.__cookie = tokens.ownkey;
    assert.equal((await putLimits({ perMinute: 5, perDay: 50 })).status, 403);
    g.__cookie = tokens.boss;
    for (const bad of [{ perMinute: 0, perDay: 50 }, { perMinute: 1.5, perDay: 50 }, { perMinute: 10, perDay: 5 }, { perMinute: 5, perDay: 200_000 }, { perMinute: 5 }]) {
      assert.equal((await putLimits(bad)).status, 422, JSON.stringify(bad));
    }
    assert.deepEqual(await getLimits(), DEFAULT_LIMITS, "nothing saved");
  });

  test("a new limit applies from the next message, and an account's own key isn't limited", async () => {
    g.__cookie = tokens.boss;
    assert.equal((await putLimits({ perMinute: 1, perDay: 100 })).status, 200);
    assert.ok(await all("SELECT 1 FROM audit_events WHERE type = 'admin.ai_limits_set'"));
    assert.equal(await chat(tokens.boss), 200);
    assert.equal(await chat(tokens.boss), 429, "the second message this minute is refused");
    assert.equal(await chat(tokens.ownkey), 200);
    assert.equal(await chat(tokens.ownkey), 200, "own key: no limit");
  });
});
