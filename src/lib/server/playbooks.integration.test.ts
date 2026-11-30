import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";

/** Real SQLite in a temp folder. Never touches data/. */
const dir = mkdtempSync(path.join(tmpdir(), "jarvis-play-"));
process.env.APP_PGLITE_DIR = "memory://";
process.env.APP_STORAGE_DIR = path.join(dir, "storage");

const { closeDb } = await import("./db");
const { createUser } = await import("./auth");
const J = await import("./repo/journal");
const P = await import("./repo/playbooks");
const { TradeInput } = await import("@/lib/domain/types");
const { MissedInput, PlaybookInput } = await import("@/lib/domain/playbooks");
const { playbookStats } = await import("@/lib/domain/metrics");

let owner = 0;
let other = 0;
let account = 0;

before(async () => {
  owner = ((await createUser("o@example.test", "correct horse battery", "O")) as { id: number }).id;
  other = ((await createUser("x@example.test", "correct horse battery", "X")) as { id: number }).id;
  account = (await J.createAccount(owner, { name: "Main", broker: "", currency: "USD", startingBalance: 0 })).id;
});

after(async () => {
  await closeDb();
  rmSync(dir, { recursive: true, force: true });
});

const trade = (over: Record<string, unknown> = {}) =>
  TradeInput.parse({ accountId: account, symbol: "EURUSD", side: "long", openedAt: "2026-02-02T09:00:00.000Z", closedAt: "2026-02-02T10:00:00.000Z", entryPrice: 1.1, exitPrice: 1.11, quantity: 1000, ...over });
const input = (over: Record<string, unknown> = {}) => PlaybookInput.parse({ name: "Breakout", ...over });
let counter = 0;
const named = (rules: { group: string; text: string }[] = []) => P.createPlaybook(owner, input({ name: `Book ${++counter}`, rules }));
const RULES = [{ group: "Entry", text: "A" }, { group: "Exit", text: "B" }];

describe("playbooks", () => {
  test("a strategy named on a trade is the same playbook, not a second one", async () => {
    const t = await J.createTrade(owner, trade({ strategy: "Named on a trade" }));
    const p = (await P.listPlaybooks(owner)).find((x) => x.name === "Named on a trade");
    assert.ok(p);
    assert.equal((await P.tradeChecklist(owner, t.id))?.strategyId, p.id);
  });

  test("rules save in order, and a rule edited keeps its id", async () => {
    const p = await named(RULES);
    assert.deepEqual(p.rules.map((r) => r.text), ["A", "B"]);
    const [a, b] = p.rules;
    const next = (await P.updatePlaybook(owner, p.id, { rules: [{ id: b.id, group: "Exit", text: "B edited" }, { id: a.id, group: "Entry", text: "A" }, { group: "Risk", text: "C" }] }))!;
    assert.deepEqual(next.rules.map((r) => r.text), ["B edited", "A", "C"]);
    assert.equal(next.rules[0].id, b.id);
  });

  test("a name in use is reported, and renaming to its own name isn't", async () => {
    const p = await named();
    assert.equal(await P.playbookNameTaken(owner, p.name), true);
    assert.equal(await P.playbookNameTaken(owner, p.name, p.id), false);
    assert.equal(await P.playbookNameTaken(other, p.name), false);
  });

  test("renaming moves its trades with it", async () => {
    const t = await J.createTrade(owner, trade({ strategy: "Old name" }));
    const p = (await P.listPlaybooks(owner)).find((x) => x.name === "Old name")!;
    await P.updatePlaybook(owner, p.id, { name: "New name" });
    assert.equal((await J.getTrade(owner, t.id))?.strategy, "New name");
  });

  test("deleting one keeps its trades and missed trades, with no playbook", async () => {
    const t = await J.createTrade(owner, trade({ strategy: "Going away" }));
    const p = (await P.listPlaybooks(owner)).find((x) => x.name === "Going away")!;
    const m = await P.createMissed(owner, MissedInput.parse({ strategyId: p.id, symbol: "A", side: "long", at: "2026-02-02T09:00:00Z", entryPrice: 10 }));
    assert.equal(await P.deletePlaybook(owner, p.id), true);
    assert.equal((await J.getTrade(owner, t.id))?.strategy, "");
    assert.equal((await P.listMissed(owner)).find((x) => x.id === m.id)?.strategyId, null);
  });

  test("another user can't read, change or delete it", async () => {
    const p = await named(RULES);
    assert.equal(await P.getPlaybook(other, p.id), null);
    assert.equal(await P.updatePlaybook(other, p.id, { name: "Theirs" }), null);
    assert.equal(await P.deletePlaybook(other, p.id), false);
    assert.equal((await P.listPlaybooks(other)).some((x) => x.id === p.id), false);
  });
});

describe("a trade's checklist", () => {
  const setup = async () => {
    const p = await named(RULES);
    const t = await J.createTrade(owner, trade({ strategy: p.name }));
    return { p, t };
  };

  test("starts unreviewed, and ticking stores an answer for every rule", async () => {
    const { p, t } = await setup();
    assert.equal((await P.tradeChecklist(owner, t.id))?.reviewed, false);
    const saved = (await P.saveChecklist(owner, t.id, [p.rules[0].id]))!;
    assert.equal(saved.reviewed, true);
    assert.deepEqual(saved.rules.map((r) => r.checked), [true, false]);
    assert.deepEqual((await P.checklistTotals(owner)).get(t.id), { done: 1, total: 2 });
  });

  test("clearing makes it unreviewed again, and it leaves the figures", async () => {
    const { p, t } = await setup();
    await P.saveChecklist(owner, t.id, [p.rules[0].id]);
    assert.equal((await P.saveChecklist(owner, t.id, null))?.reviewed, false);
    assert.equal((await P.checklistTotals(owner)).has(t.id), false);
  });

  test("a rule added later doesn't lower a trade already reviewed", async () => {
    const { p, t } = await setup();
    await P.saveChecklist(owner, t.id, p.rules.map((r) => r.id));
    await P.updatePlaybook(owner, p.id, { rules: [...p.rules, { group: "Risk", text: "New" }] });
    assert.deepEqual((await P.checklistTotals(owner)).get(t.id), { done: 2, total: 2 });
    assert.equal(playbookStats([(await J.getTrade(owner, t.id))!], await P.checklistTotals(owner)).adherence, 1);
  });

  test("a rule removed takes its answers with it", async () => {
    const { p, t } = await setup();
    await P.saveChecklist(owner, t.id, [p.rules[0].id]);
    await P.updatePlaybook(owner, p.id, { rules: [p.rules[0]] });
    assert.deepEqual((await P.checklistTotals(owner)).get(t.id), { done: 1, total: 1 });
  });

  test("moving a trade to another playbook leaves the old answers out, and moving back brings them back", async () => {
    const { p, t } = await setup();
    await P.saveChecklist(owner, t.id, p.rules.map((r) => r.id));
    await J.bulkUpdateTrades(owner, [t.id], { type: "setStrategy", name: "Elsewhere" });
    assert.equal((await P.checklistTotals(owner)).has(t.id), false);
    assert.equal((await P.tradeChecklist(owner, t.id))?.strategy, "Elsewhere");
    await J.bulkUpdateTrades(owner, [t.id], { type: "setStrategy", name: p.name });
    assert.deepEqual((await P.checklistTotals(owner)).get(t.id), { done: 2, total: 2 });
  });

  test("a rule from another playbook is ignored", async () => {
    const { t } = await setup();
    const foreign = (await named(RULES)).rules[0].id;
    assert.deepEqual((await P.saveChecklist(owner, t.id, [foreign]))?.rules.map((r) => r.checked), [false, false]);
  });

  test("another user's trade can't be read or answered", async () => {
    const { p, t } = await setup();
    assert.equal(await P.tradeChecklist(other, t.id), null);
    assert.equal(await P.saveChecklist(other, t.id, [p.rules[0].id]), null);
    assert.equal((await P.checklistTotals(other)).size, 0);
  });

  test("a synced trade can be reviewed", async () => {
    const p = await named(RULES);
    const t = await J.createTrade(owner, trade({ strategy: p.name }), { source: "mt5", sourceKey: "pos:9" });
    assert.equal((await P.saveChecklist(owner, t.id, [p.rules[0].id]))?.reviewed, true);
  });

  test("a trade with no playbook has no checklist to answer", async () => {
    const t = await J.createTrade(owner, trade());
    assert.deepEqual(await P.tradeChecklist(owner, t.id), { strategyId: null, strategy: null, reviewed: false, rules: [] });
  });
});

describe("missed trades", () => {
  test("stored with their R, never as trades", async () => {
    const before = (await J.listTrades(owner)).length;
    const m = await P.createMissed(owner, MissedInput.parse({ symbol: "aapl", side: "long", at: "2026-02-02T09:00:00Z", entryPrice: 100, stopPrice: 98, exitPrice: 106, reason: "Hesitated" }));
    assert.deepEqual([m.symbol, m.r, m.reason], ["AAPL", 3, "Hesitated"]);
    assert.equal((await J.listTrades(owner)).length, before);
  });

  test("another user can't see or delete them", async () => {
    const m = await P.createMissed(owner, MissedInput.parse({ symbol: "B", side: "long", at: "2026-02-02T09:00:00Z", entryPrice: 10 }));
    assert.equal((await P.listMissed(other)).length, 0);
    assert.equal(await P.deleteMissed(other, m.id), false);
    assert.equal(await P.deleteMissed(owner, m.id), true);
  });
});

describe("the whole journal", () => {
  test("delete everything and the export cover playbooks", async () => {
    const u = ((await createUser("d@example.test", "correct horse battery", "D")) as { id: number }).id;
    const a = await J.createAccount(u, { name: "Mine", broker: "", currency: "USD", startingBalance: 0 });
    const p = await P.createPlaybook(u, input({ rules: RULES }));
    const t = await J.createTrade(u, trade({ accountId: a.id, strategy: p.name }));
    await P.saveChecklist(u, t.id, [p.rules[0].id]);
    await P.createMissed(u, MissedInput.parse({ strategyId: p.id, symbol: "A", side: "long", at: "2026-02-02T09:00:00Z", entryPrice: 10 }));
    const e = await J.exportAll(u);
    assert.deepEqual([e.strategyRules.length, e.tradeRuleChecks.length, e.missedTrades.length], [2, 2, 1]);
    await J.deleteAllData(u);
    assert.equal((await P.listPlaybooks(u)).length, 0);
    assert.equal((await P.listMissed(u)).length, 0);
  });
});
