import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";

/** Real Postgres (PGlite, in memory) and the real session code. Only the market-data provider is swapped. */
const dir = mkdtempSync(path.join(tmpdir(), "jarvis-backtest-"));
process.env.APP_PGLITE_DIR = "memory://";
process.env.APP_STORAGE_DIR = path.join(dir, "storage");
process.env.ENCRYPTION_KEY = randomBytes(32).toString("base64");

type Fake = { on: boolean; bars: number[][]; requests: number };
const fakes = globalThis as unknown as { __btFake: Fake };
fakes.__btFake = { on: true, bars: [], requests: 0 };
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "./provider" || spec.endsWith("/market/provider")) {
      return { url: `data:text/javascript,${encodeURIComponent(`const f = globalThis.__btFake;
        export class MarketDataError extends Error {}
        export function marketData() {
          return f.on ? { name: "Test vendor", async bars(symbol, tf, from, to) { f.requests++; return f.bars.filter((b) => b[0] >= from && b[0] <= to).map(([t, o, h, l, c]) => ({ t, o, h, l, c })); }, async calendar() { return []; } } : null;
        }`)}`, shortCircuit: true };
    }
    return next(spec, ctx);
  },
});

const { closeDb } = await import("./db");
const { createUser } = await import("./auth");
const J = await import("./repo/journal");
const B = await import("./backtests");

const fake = fakes.__btFake;
const S = Date.parse("2026-03-02T10:00:00Z") / 1000;
const iso = (t: number) => new Date(t * 1000).toISOString();
// Warm-up bars before the start close at 100. Then: a quiet bar, a bar up to 104.5, then a fall to 97.
const bar = (t: number, o: number, h: number, l: number, c: number) => [t, o, h, l, c, 1];
fake.bars = [
  ...Array.from({ length: 5 }, (_, i) => bar(S - 300 + i * 60, 100, 100.4, 99.6, 100)),
  bar(S, 100, 101, 99, 100.5),
  bar(S + 60, 100.5, 104.5, 100, 104),
  bar(S + 120, 104, 104, 97, 97.5),
  bar(S + 180, 97.5, 98, 96.5, 97),
];

let owner = 0;
let other = 0;
let live = 0;
const input = { name: "Gold practice", symbol: "XAUUSD", timeframe: "M1" as const, start: iso(S), end: iso(S + 180), startingBalance: 5000, strategy: "" };

before(async () => {
  owner = ((await createUser("bt@example.test", "correct horse battery", "B")) as { id: number }).id;
  other = ((await createUser("other@example.test", "correct horse battery", "O")) as { id: number }).id;
  live = (await J.createAccount(owner, { name: "Live", broker: "", currency: "USD", startingBalance: 0 }, { source: "mt5" })).id;
  // The user's own spec for gold: a session uses it over the standard lot.
  await J.saveBrokerInstrument(live, { symbol: "XAUUSD", assetClass: "metal", contractSize: 10, digits: 2, point: 0.01, tickSize: 0.01, tickValue: 0.1, pipSize: 0.1, baseCurrency: "XAU", quoteCurrency: "USD", profitCurrency: "USD" });
});

after(async () => {
  await closeDb();
  rmSync(dir, { recursive: true, force: true });
});

describe("backtest sessions", () => {
  test("without market data on the site, it says so and nothing is made", async () => {
    fake.on = false;
    const r = await B.createSession(other, input);
    fake.on = true;
    assert.equal(r.ok, false);
    assert.match((r as { reason: string }).reason, /market data isn't set up/);
    assert.equal((await B.listSessions(other)).length, 0);
  });

  test("an instrument with no prices is refused, and anything not a pair or metal isn't asked for", async () => {
    const before = fake.requests;
    const r = await B.createSession(owner, { ...input, symbol: "US100" });
    assert.equal(r.ok, false);
    assert.equal(fake.requests, before);
    assert.equal((await B.listSessions(owner)).length, 0);
  });

  test("a session opens on the warm-up, and the page never gets a bar past it", async () => {
    const r = await B.createSession(owner, input);
    assert.ok(r.ok);
    const view = (await B.sessionView(owner, r.session.id))!;
    assert.equal(view.session.cursor, iso(S - 60));
    assert.ok(view.bars.every((b) => b.t <= S - 60));
    assert.equal(view.bars.length, 5);
    assert.equal((await J.getAccount(owner, r.session.accountId))?.source, "backtest");
    assert.equal(view.session.startingBalance, 5000);
  });

  test("a long fills at the bar's close, then its target closes it, with P&L worked out like any trade", async () => {
    const s = (await B.listSessions(owner))[0];
    assert.equal((await B.placeOrder(owner, s.id, { side: "long", quantity: 2, stopPrice: 100, targetPrice: 104, note: "" })).ok, false);
    const placed = await B.placeOrder(owner, s.id, { side: "long", quantity: 2, stopPrice: 98, targetPrice: 104, note: "Range break" });
    assert.ok(placed.ok);
    const opened = (await J.getTrade(owner, placed.tradeId!))!;
    assert.deepEqual([opened.entryPrice, opened.openedAt, opened.multiplier, opened.status, opened.source, opened.entryReason], [100, iso(S - 1), 10, "open", "backtest", "Range break"]);

    assert.ok((await B.stepSession(owner, s.id, 1)).ok); // the quiet bar: nothing happens
    assert.equal(await (await J.getTrade(owner, placed.tradeId!))!.status, "open");
    assert.ok((await B.stepSession(owner, s.id, 1)).ok);
    const t = (await J.getTrade(owner, placed.tradeId!))!;
    // (104 - 100) x 2 x 10 = 80, with the stop 2 away: 20 x 2 = 40 at risk, so 2R. High 104.5, low 99 while open.
    assert.deepEqual([t.status, t.exitPrice, t.closedAt, t.pnl, t.rMultiple, t.exitReason, t.mfe, t.mae], ["closed", 104, iso(S + 60), 80, 2, "Target reached", 4.5, 1]);
  });

  test("a short closed by hand fills at the current close", async () => {
    const s = (await B.listSessions(owner))[0];
    const placed = await B.placeOrder(owner, s.id, { side: "short", quantity: 1, stopPrice: null, targetPrice: null, note: "" });
    await B.stepSession(owner, s.id, 1);
    assert.ok((await B.closePosition(owner, s.id, placed.tradeId!)).ok);
    const t = (await J.getTrade(owner, placed.tradeId!))!;
    // In at 104, out at 97.5: 6.5 x 1 x 10 = 65.
    assert.deepEqual([t.exitPrice, t.pnl, t.exitReason, t.closedAt], [97.5, 65, "Closed by hand", iso(S + 179)]);
    assert.equal((await B.closePosition(owner, s.id, placed.tradeId!)).ok, false);
  });

  test("at the last bar, no new trade can open, and stepping stays put", async () => {
    const s = (await B.listSessions(owner))[0];
    await B.stepSession(owner, s.id, 50);
    const view = (await B.sessionView(owner, s.id))!;
    assert.equal(view.atEnd, true);
    assert.equal(view.session.cursor, iso(S + 180));
    assert.match(((await B.placeOrder(owner, s.id, { side: "long", quantity: 1, stopPrice: null, targetPrice: null, note: "" })) as { reason: string }).reason, /reached its end/);
  });

  test("backtest trades stay out of live figures, and show when their session is asked for", async () => {
    const s = (await B.listSessions(owner))[0];
    assert.equal((await J.listTrades(owner)).length, 0);
    assert.equal((await J.listTrades(owner, { accountId: s.accountId })).length, 2);
    assert.equal((await J.listTrades(owner, { source: "backtest" })).length, 2);
    assert.equal(s.netPnl, 145);
  });

  test("another user sees none of it and can't act on it", async () => {
    const s = (await B.listSessions(owner))[0];
    assert.equal(await B.getSession(other, s.id), null);
    assert.equal((await B.stepSession(other, s.id, 1)).ok, false);
    assert.equal(await B.deleteSession(other, s.id), null);
  });

  test("deleting a session removes its account and trades, and nothing else", async () => {
    const s = (await B.listSessions(owner))[0];
    assert.deepEqual(await B.deleteSession(owner, s.id), []);
    assert.equal(await B.getSession(owner, s.id), null);
    assert.equal((await J.listTrades(owner, { source: "backtest" })).length, 0);
    assert.ok(await J.getAccount(owner, live));
  });
});
