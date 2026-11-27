import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";

/** Real SQLite in a temp folder, and the local embedding model when it's installed. Never touches data/. */
const dir = mkdtempSync(path.join(tmpdir(), "jarvis-rag-"));
process.env.KESTREL_DB_PATH = path.join(dir, "test.db");

const { db } = await import("../db");
const { createUser } = await import("../auth");
const J = await import("../repo/journal");
const N = await import("../repo/notes");
const D = await import("../repo/daily");
const P = await import("../repo/playbooks");
const { getSettings } = await import("../repo/settings");
const { retrieve } = await import("./rag");
const { buildContext } = await import("./context");
const { systemPrompt } = await import("./prompt");
const { demoProvider } = await import("./providers/demo");
const { TradeInput, DailyInput } = await import("@/lib/domain/types");
const { NoteInput } = await import("@/lib/domain/notes");
const { PlaybookInput } = await import("@/lib/domain/playbooks");

let owner = 0;
let other = 0;
let gold = 0;
let euro = 0;

const trade = (user: number, account: number, over: Record<string, unknown>) =>
  J.createTrade(user, TradeInput.parse({ accountId: account, side: "long", openedAt: "2026-02-02T09:00:00.000Z", closedAt: "2026-02-02T10:00:00.000Z", entryPrice: 1.1, exitPrice: 1.09, quantity: 1000, ...over }));

before(async () => {
  db();
  owner = ((await createUser("o@example.test", "correct horse battery", "O")) as { id: number }).id;
  other = ((await createUser("x@example.test", "correct horse battery", "X")) as { id: number }).id;
  const mine = J.createAccount(owner, { name: "Main", broker: "", currency: "USD", startingBalance: 0 }).id;
  const theirs = J.createAccount(other, { name: "Theirs", broker: "", currency: "USD", startingBalance: 0 }).id;
  gold = trade(owner, mine, { symbol: "XAUUSD", entryPrice: 2000, exitPrice: 1990, quantity: 1, notes: "Chased the spike after the news candle and moved my stop." }).id;
  euro = trade(owner, mine, { symbol: "EURUSD", emotionBefore: "calm", notes: "Clean London breakout." }).id;
  trade(other, theirs, { symbol: "XAUUSD", entryPrice: 2000, exitPrice: 1990, quantity: 1, notes: "Secret gold note from another user: moved my stop." });
  D.saveDay(owner, DailyInput.parse({ date: "2026-02-02", plan: "Only trade gold after the news settles.", recap: "Broke my news rule on gold." }));
  N.createNote(owner, NoteInput.parse({ title: "Stop discipline", body: "Never move a stop once the trade is live." }));
  N.createNote(other, NoteInput.parse({ title: "Other user's stop note", body: "Never move a stop. Private to the other user." }));
  P.createPlaybook(owner, PlaybookInput.parse({ name: "News fade", rules: [{ group: "Risk", text: "Wait 15 minutes after high-impact news." }] }));
});

after(() => {
  db().close();
  rmSync(dir, { recursive: true, force: true });
});

const ask = (user: number, q: string, sharing: "metrics" | "trades" | "trades_with_notes" = "trades_with_notes") => retrieve(user, q, sharing, 8);

describe("retrieval over the user's own records", () => {
  test("finds the matching trade, journal day, note and playbook", async () => {
    const hits = await ask(owner, "Why do I keep moving my stop on gold after news?");
    const keys = hits.map((h) => `${h.kind}:${h.ref}`);
    assert.ok(keys.includes(`trade_note:${gold}`), keys.join(" "));
    assert.ok(keys.includes("journal:2026-02-02"), keys.join(" "));
    assert.ok(hits.some((h) => h.kind === "note" && h.text.startsWith("Stop discipline")));
    assert.ok(hits.some((h) => h.kind === "playbook"));
  });

  test("never returns another user's records, either way round", async () => {
    const mine = await ask(owner, "secret gold note from another user, private");
    assert.ok(mine.every((h) => !/another user|Private to the other/.test(h.text)));
    const theirs = await ask(other, "stop gold news London breakout discipline playbook");
    assert.ok(theirs.length > 0);
    assert.ok(theirs.every((h) => !/Chased the spike|London breakout|Broke my news rule|Stop discipline|News fade/.test(h.text)));
    const rows = db().prepare("SELECT DISTINCT user_id FROM rag_chunks WHERE text LIKE '%Secret gold note%'").all() as { user_id: number }[];
    assert.deepEqual(rows.map((r) => r.user_id), [other]);
  });

  test("respects the sharing level", async () => {
    assert.deepEqual(await ask(owner, "gold stop news", "metrics"), []);
    const tradesOnly = await ask(owner, "gold stop news", "trades");
    assert.ok(tradesOnly.length > 0 && tradesOnly.every((h) => h.kind === "trade"));
  });

  test("forgets records once they're deleted", async () => {
    J.setTradesDeleted(owner, [euro], true);
    const hits = await ask(owner, "EURUSD London breakout");
    assert.ok(hits.every((h) => h.ref !== String(euro)));
    J.setTradesDeleted(owner, [euro], false);
  });
});

describe("the coach answers from what it found", () => {
  test("retrieved records reach the prompt and the reply cites them", async () => {
    const settings = { ...getSettings(owner), jarvis: { ...getSettings(owner).jarvis, sharing: "trades_with_notes" as const } };
    const q = "Why do I keep moving my stop on gold?";
    const ctx = buildContext(owner, settings, null, undefined, await ask(owner, q));
    assert.ok(ctx.retrievedTrades.some((t) => t.id === gold));
    assert.ok(ctx.disclosure.some((d) => d.includes("records found for this question")));
    assert.match(systemPrompt(ctx), /records_found_for_this_question/);

    let reply = "";
    for await (const piece of demoProvider.stream({ model: "jarvis-demo", system: "", messages: [{ role: "user", content: q }], context: ctx, signal: new AbortController().signal })) reply += piece;
    assert.match(reply, new RegExp(`\\[#${gold}\\]`));
  });

  test("with trades shared but not notes, nothing written reaches the prompt", async () => {
    const settings = { ...getSettings(owner), jarvis: { ...getSettings(owner).jarvis, sharing: "trades" as const } };
    const ctx = buildContext(owner, settings, null, undefined, await ask(owner, "gold stop news", "trades"));
    assert.equal(ctx.retrievedRecords.length, 0);
    assert.doesNotMatch(systemPrompt(ctx), /Chased the spike|Stop discipline|Broke my news rule/);
  });
});
