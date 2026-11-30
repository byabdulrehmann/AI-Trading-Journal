import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";

/** Real Postgres (PGlite, in memory), real bar code. Only the provider is swapped, so nothing leaves this machine. */
const dir = mkdtempSync(path.join(tmpdir(), "jarvis-prices-"));
process.env.APP_PGLITE_DIR = "memory://";
process.env.APP_STORAGE_DIR = path.join(dir, "storage");

type Fake = { on: boolean; next: () => unknown[]; asked: { symbol: string; tf: string; from: number; to: number }[] };
const fakes = globalThis as unknown as { __provider: Fake };
fakes.__provider = { on: true, next: () => [], asked: [] };
const stub = (js: string) => ({ url: `data:text/javascript,${encodeURIComponent(js)}`, shortCircuit: true });
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "./provider" || spec.endsWith("/market/provider")) {
      return stub(`const f = globalThis.__provider;
        export class MarketDataError extends Error {}
        export function marketData() {
          return f.on ? { name: "Test vendor", async bars(symbol, tf, from, to) { f.asked.push({ symbol, tf, from, to }); return f.next(); }, async calendar() { return []; } } : null;
        }`);
    }
    return next(spec, ctx);
  },
});

const { closeDb } = await import("../db");
const { createUser } = await import("../auth");
const J = await import("../repo/journal");
const { priceBars } = await import("./bars");
const { tradeBars } = await import("../tradeBars");
const { TradeInput } = await import("@/lib/domain/types");

const fake = fakes.__provider;
const NOW = 2_000_000_000;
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
beforeEach(() => {
  fake.on = true;
  fake.next = () => [];
  fake.asked.length = 0;
});

const bar = (t: number, o = 1, h = 1, l = 1, c = 1) => ({ t, o, h, l, c });

describe("reading bars", () => {
  test("with no provider it says so and asks nothing", async () => {
    fake.on = false;
    const r = await priceBars("EURUSD", "M5", 1_000, 2_000, NOW);
    assert.deepEqual(r, { ok: false, reason: "No price data: market data isn't set up on this site yet." });
  });

  test("a broker's symbol is asked for by its market name, and anything else isn't asked at all", async () => {
    fake.next = () => [bar(3_000)];
    assert.equal((await priceBars("eurusd.m", "M5", 3_000, 3_300, NOW)).ok, true);
    assert.equal((await priceBars("GOLD", "M5", 3_000, 3_300, NOW)).ok, true);
    assert.deepEqual(fake.asked.map((a) => a.symbol), ["EURUSD", "XAUUSD"]);
    const index = await priceBars("US100", "M5", 3_000, 3_300, NOW);
    assert.equal(index.ok, false);
    assert.equal(fake.asked.length, 2);
  });

  test("a range already fetched comes from storage, without asking again, and is shared by every account", async () => {
    fake.next = () => [bar(10_000, 1, 2, 0.5, 1.5), bar(10_300, 1.5, 2, 1, 1.8)];
    const first = await priceBars("GBPUSD", "M5", 10_000, 10_300, NOW);
    assert.deepEqual(first, { ok: true, source: "Test vendor", bars: [bar(10_000, 1, 2, 0.5, 1.5), bar(10_300, 1.5, 2, 1, 1.8)] });
    fake.next = () => { throw new Error("must not be asked"); };
    assert.deepEqual(await priceBars("GBPUSD", "M5", 10_000, 10_300, NOW), first);
    assert.equal(fake.asked.length, 1);
  });

  test("a range reaching the present is asked again, since the last bar is still forming", async () => {
    fake.next = () => [bar(NOW - 100)];
    await priceBars("AUDUSD", "M5", NOW - 600, NOW, NOW);
    await priceBars("AUDUSD", "M5", NOW - 600, NOW, NOW);
    assert.equal(fake.asked.length, 2);
  });

  test("no history is said plainly, and a failure shows only what's safe to show", async () => {
    const empty = await priceBars("NZDUSD", "H1", 50_000, 60_000, NOW);
    assert.deepEqual(empty, { ok: false, reason: "Test vendor has no NZDUSD prices for that time." });
    fake.next = () => { throw new Error("connect ECONNREFUSED 10.0.0.1:443 apikey=SECRET"); };
    const failed = await priceBars("USDCAD", "H1", 50_000, 60_000, NOW);
    assert.equal(failed.ok, false);
    assert.ok(!JSON.stringify(failed).includes("SECRET"));
    assert.ok(!JSON.stringify(failed).includes("10.0.0.1"));
  });
});

describe("a trade's bars", () => {
  const trade = (over: Record<string, unknown> = {}) =>
    J.createTrade(owner, TradeInput.parse({ accountId: account, symbol: "EURUSD", side: "long", openedAt: "2026-02-02T09:00:00.000Z", closedAt: "2026-02-02T10:00:00.000Z", entryPrice: 100, exitPrice: 101, quantity: 2, multiplier: 10, ...over }));
  const at = (iso: string) => Date.parse(iso) / 1000;

  test("MAE and MFE come only from bars while the trade was open, and are saved", async () => {
    const t = await trade({ symbol: "EURCHF" });
    fake.next = () => [
      bar(at("2026-02-02T08:50:00Z"), 100, 150, 50, 100), // before the trade: its wild range must not count
      bar(at("2026-02-02T09:00:00Z"), 100, 103, 99, 101),
      bar(at("2026-02-02T09:55:00Z"), 101, 104, 97, 101),
      bar(at("2026-02-02T10:05:00Z"), 100, 170, 30, 100), // after it
    ];
    const r = await tradeBars(owner, (await J.getTrade(owner, t.id))!);
    assert.equal(r.source, "Test vendor");
    assert.equal(r.bars.length, 4);
    const saved = (await J.getTrade(owner, t.id))!;
    assert.deepEqual([saved.mae, saved.mfe], [3, 4]); // 100 - 97, 104 - 100
    assert.deepEqual(r.markers.map((m) => m.role), ["entry", "exit"]);
  });

  test("a trade with no prices gets no bars and keeps no reading", async () => {
    const t = await trade({ symbol: "EURNZD" });
    const r = await tradeBars(owner, (await J.getTrade(owner, t.id))!);
    assert.deepEqual([r.source, r.bars.length], [null, 0]);
    assert.ok(r.reason);
    assert.equal((await J.getTrade(owner, t.id))?.mae, null);
  });
});
