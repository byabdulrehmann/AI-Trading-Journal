import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";

/** Real Postgres (PGlite, in memory). Never touches data/. */
const dir = mkdtempSync(path.join(tmpdir(), "jarvis-found-"));
process.env.APP_PGLITE_DIR = "memory://";
process.env.APP_STORAGE_DIR = path.join(dir, "storage");

const { claim, closeDb, deleteSetting } = await import("./db");
const { createUser } = await import("./auth");
const J = await import("./repo/journal");
const { updateSettings } = await import("./repo/settings");
const { TradeInput } = await import("@/lib/domain/types");

let owner = 0;
let account = 0;

before(async () => {
  owner = ((await createUser("o@example.test", "correct horse battery", "O")) as { id: number }).id;
  account = (await J.createAccount(owner, { name: "Main", broker: "", currency: "USD", startingBalance: 0 })).id;
});

after(async () => {
  await closeDb();
  rmSync(dir, { recursive: true, force: true });
});

const trade = (over: Record<string, unknown> = {}) =>
  TradeInput.parse({ accountId: account, symbol: "EURUSD", side: "long", openedAt: "2026-02-02T09:00:00.000Z", closedAt: "2026-02-02T10:00:00.000Z", entryPrice: 1.1, exitPrice: 1.11, quantity: 1000, ...over });

describe("options", () => {
  const option = { symbol: "AAPL C190", assetClass: "option", multiplier: 100, entryPrice: 4.2, exitPrice: 5.7, quantity: 2, commission: 2.6 };

  test("an option needs its right, strike and expiry", () => {
    const r = TradeInput.safeParse({ accountId: 1, side: "long", openedAt: "2026-02-02T09:00:00Z", ...option, closedAt: "2026-02-02T10:00:00Z" });
    assert.equal(r.success, false);
    assert.deepEqual(r.error?.issues.map((i) => i.path[0]).sort(), ["expiry", "optionRight", "strike"]);
  });

  test("details are stored, and P&L uses the 100 multiplier", async () => {
    const t = await J.createTrade(owner, trade({ ...option, optionRight: "call", strike: 190, expiry: "2026-03-20" }));
    assert.deepEqual([t.optionRight, t.strike, t.expiry], ["call", 190, "2026-03-20"]);
    assert.equal(t.pnl, 297.4); // 1.50 x 2 x 100 - 2.60
  });

  test("details on a non-option are dropped", async () => {
    const t = await J.createTrade(owner, trade({ optionRight: "put", strike: 5, expiry: "2026-03-20" }));
    assert.deepEqual([t.optionRight, t.strike, t.expiry], [null, null, null]);
  });
});

describe("filters", () => {
  let ids: Record<string, number>;
  before(async () => {
    const add = async (name: string, over: Record<string, unknown>) => [name, (await J.createTrade(owner, trade({ symbol: "FILTER", ...over }))).id] as const;
    ids = Object.fromEntries([
      await add("a", { mistakes: ["fomo", "oversized"], emotionBefore: "calm", grade: "A", stopPrice: 1.09, assetClass: "stock", closedAt: "2026-02-02T09:03:00.000Z" }), // +1R, held 3 min
      await add("b", { mistakes: ["fomo"], emotionBefore: "anxious", grade: "F", stopPrice: 1.105, exitPrice: 1.09, side: "short", assetClass: "future", closedAt: "2026-02-02T09:45:00.000Z", entryPrice: 1.1 }), // short: stop above entry
      await add("c", { emotionBefore: "calm", assetClass: "crypto", closedAt: "2026-02-03T09:00:00.000Z" }), // no stop, held a day
    ]);
  });
  const found = async (f: Record<string, unknown>) => (await J.listTrades(owner, { symbol: "FILTER", ...f })).map((t) => t.id).sort();
  const of = (...names: string[]) => names.map((n) => ids[n]).sort();

  test("mistake matches inside the list", async () => {
    assert.deepEqual(await found({ mistake: "fomo" }), of("a", "b"));
    assert.deepEqual(await found({ mistake: "oversized" }), of("a"));
  });

  test("emotion, grade and asset class", async () => {
    assert.deepEqual(await found({ emotion: "calm" }), of("a", "c"));
    assert.deepEqual(await found({ grade: "F" }), of("b"));
    assert.deepEqual(await found({ assetClass: "future" }), of("b"));
  });

  test("R from is included, R below is not, and no stop means no match", async () => {
    const r = (await J.listTrades(owner, { symbol: "FILTER" })).find((t) => t.id === ids.a)?.rMultiple as number;
    assert.equal(r, 1);
    assert.deepEqual(await found({ rMin: 1 }), of("a", "b"));
    assert.deepEqual(await found({ rMax: 1 }), []);
    assert.deepEqual(await found({ rMin: 0.5, rMax: 1.5 }), of("a"));
  });

  test("holding time bands", async () => {
    assert.deepEqual(await found({ holdMax: 5 }), of("a"));
    assert.deepEqual(await found({ holdMin: 5, holdMax: 60 }), of("b"));
    assert.deepEqual(await found({ holdMin: 1440 }), of("c"));
  });

  test("weekday and hour follow the chosen time zone", async () => {
    const late = (await J.createTrade(owner, trade({ symbol: "ZONED", openedAt: "2026-07-01T02:30:00.000Z", closedAt: "2026-07-01T03:00:00.000Z" }))).id;
    await updateSettings(owner, { timeZone: "UTC" });
    assert.deepEqual((await J.listTrades(owner, { symbol: "ZONED", weekday: 3, hour: 2 })).map((t) => t.id), [late]); // Wednesday in UTC
    await updateSettings(owner, { timeZone: "America/New_York" });
    assert.deepEqual((await J.listTrades(owner, { symbol: "ZONED", weekday: 2, hour: 22 })).map((t) => t.id), [late]); // Tuesday evening in New York
    assert.deepEqual(await J.listTrades(owner, { symbol: "ZONED", weekday: 3 }), []);
    await updateSettings(owner, { timeZone: "" });
  });
});

describe("settings", () => {
  test("an unknown time zone and a negative fee are refused", async () => {
    await assert.rejects(async () => updateSettings(owner, { timeZone: "Mars/Olympus" }));
    await assert.rejects(async () => updateSettings(owner, { feeDefaults: { commission: -1, otherFees: 0 } }));
  });
});

describe("claim", () => {
  test("only one of many simultaneous callers wins, until the window passes or it's forgotten", async () => {
    const wins = await Promise.all(Array.from({ length: 8 }, () => claim("test", 60_000)));
    assert.equal(wins.filter(Boolean).length, 1);
    assert.equal(await claim("test", 60_000), false);
    assert.equal(await claim("test", 0), true, "a zero window always wins");
    await deleteSetting("claim:test");
    assert.equal(await claim("test", 60_000), true);
  });
});
