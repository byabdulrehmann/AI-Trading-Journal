import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import type { RawDeal } from "./normalize";
import type { SessionPayload } from "./payload";

/** Real Postgres (PGlite, in memory), the real ingest route and the real trade code. Only Next's request hooks are stubbed. */
const dir = mkdtempSync(path.join(tmpdir(), "jarvis-ingest-"));
process.env.APP_PGLITE_DIR = "memory://";
process.env.APP_STORAGE_DIR = path.join(dir, "storage");

const stub = (js: string) => ({ url: `data:text/javascript,${encodeURIComponent(js)}`, shortCircuit: true });
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "next/headers") return stub(`export async function cookies() { return { get: () => undefined, set() {}, delete() {} }; } export async function headers() { return new Headers(); }`);
    if (spec === "next/server") return stub(`export async function connection() {} export function after(fn) { return fn(); }`);
    return next(spec, ctx);
  },
});

const { all, closeDb, one } = await import("../db");
const { createUser } = await import("../auth");
const J = await import("../repo/journal");
const R = await import("../repo/mt5");
const C = await import("./connector");
const route = await import("@/app/api/ingest/mt5/route");

const T0 = 1_780_000_000;
const SERVER = "Test-Server";
let nextTicket = 5000;
let userId = 0;
let otherUserId = 0;
let token = "";
let tokenId = 0;

function deal(over: Partial<RawDeal>): RawDeal {
  const ticket = ++nextTicket;
  const time = over.time ?? T0 + ticket;
  return { ticket, order: ticket + 90000, time, time_msc: time * 1000, type: 0, entry: 0, position_id: 1, volume: 1, price: 1.1, commission: -2, swap: 0, profit: 0, fee: 0, symbol: "EURUSD", ...over };
}

function payload(over: Partial<SessionPayload> = {}, login = 777): SessionPayload {
  return {
    account: { login, currency: "USD", company: "Test Broker", balance: 1000, equity: 1010, margin: 50, margin_free: 960, margin_level: 2020, profit: 10, leverage: 100, margin_mode: 2, trade_allowed: true },
    positions: [],
    orders: [],
    deals: [],
    history_orders: [],
    symbols: { EURUSD: { name: "EURUSD", trade_contract_size: 100000, digits: 5, point: 0.00001, trade_tick_size: 0.00001, trade_tick_value: 1, currency_base: "EUR", currency_profit: "USD" } },
    // A live quote at a +2h broker clock.
    quote_time: T0 + 7200,
    utc_now: T0,
    ...over,
  };
}

/** One report through the real route, as the connector sends it. */
async function send(body: unknown, bearer = token) {
  const res = await route.POST(new Request("http://localhost/api/ingest/mt5", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` }, body: JSON.stringify(body) }));
  return { status: res.status, body: (await res.json()) as { accountId: number; dealsNew: number; tradesCreated: number; error?: string } };
}
async function report(over: Partial<SessionPayload> = {}, login = 777) {
  const r = await send({ server: SERVER, payload: payload(over, login) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.accountId;
}

const counts = async (accountId: number) => (await one("SELECT (SELECT COUNT(*) FROM trades WHERE account_id = ?) AS trades, (SELECT COUNT(*) FROM executions WHERE account_id = ?) AS executions, (SELECT COUNT(*) FROM orders WHERE account_id = ?) AS orders", accountId, accountId, accountId)) as { trades: number; executions: number; orders: number };
const tradesOf = (accountId: number, user = userId) => J.listTrades(user, { accountId });

before(async () => {
  userId = ((await createUser("owner@example.test", "correct horse battery", "Owner")) as { id: number }).id;
  otherUserId = ((await createUser("other@example.test", "another long password", "")) as { id: number }).id;
  ({ token, id: tokenId } = (await C.createToken(userId, "Office PC"))!);
});

after(async () => {
  await closeDb();
  rmSync(dir, { recursive: true, force: true });
});

describe("connector tokens", () => {
  test("shown once, stored only as a hash, listed without the token", async () => {
    assert.match(token, /^mt5c_[A-Za-z0-9_-]{43}$/);
    const rows = await all<{ token_hash: string }>("SELECT token_hash FROM connector_tokens");
    assert.ok(rows.every((r) => r.token_hash !== token && !r.token_hash.includes(token.slice(5))));
    const listed = await C.listTokens(userId);
    assert.deepEqual(listed.map((t) => t.label), ["Office PC"]);
    assert.ok(!JSON.stringify(listed).includes(token.slice(5)));
  });

  test("a missing, wrong or revoked token is refused, and nothing is stored", async () => {
    const before = await one<{ n: number }>("SELECT COUNT(*) AS n FROM accounts");
    assert.equal((await send({ server: SERVER, payload: payload({}, 1) }, "")).status, 401);
    assert.equal((await send({ server: SERVER, payload: payload({}, 1) }, "mt5c_not-a-real-token-at-all-xxxxxxxxxxxxxxxx")).status, 401);
    const spare = (await C.createToken(userId, "spare"))!;
    assert.equal(await C.revokeToken(otherUserId, spare.id), false, "another user can't revoke it");
    assert.equal(await C.revokeToken(userId, spare.id), true);
    assert.equal((await send({ server: SERVER, payload: payload({}, 1) }, spare.token)).status, 401);
    assert.deepEqual(await one("SELECT COUNT(*) AS n FROM accounts"), before);
  });

  test("a malformed report is refused whole", async () => {
    const before = await counts(0);
    const bad = payload({ deals: [deal({ position_id: 9 })] });
    (bad.deals[0] as unknown as Record<string, unknown>).price = "1.1; DROP TABLE trades";
    assert.equal((await send({ server: SERVER, payload: bad })).status, 422);
    assert.equal((await send({ server: "", payload: payload() })).status, 422);
    assert.equal((await send({ server: SERVER, payload: { ...payload(), deals: Array.from({ length: 2001 }, () => deal({})) } })).status, 422);
    assert.deepEqual(await counts(0), before);
  });

  test("the first report makes the account in the broker's currency, the next ones reuse it, and the token records its use", async () => {
    const id = await report({}, 1001);
    assert.equal(await report({}, 1001), id);
    const a = (await J.getAccount(userId, id))!;
    assert.deepEqual([a.source, a.currency, a.name], ["mt5", "USD", "Test Broker 1001"]);
    const c = (await R.getConnection(userId, id))!;
    assert.deepEqual([c.state, c.login, c.server, c.balance], ["connected", "1001", SERVER, 1000]);
    assert.ok((await C.listTokens(userId)).find((t) => t.id === tokenId)!.lastUsedAt);
  });

  test("the same login and server under another user is that user's own, separate account", async () => {
    const mine = await report({}, 1002);
    const theirs = (await C.createToken(otherUserId, ""))!;
    const r = await send({ server: SERVER, payload: payload({ deals: [deal({ position_id: 77 })] }, 1002) }, theirs.token);
    assert.equal(r.status, 200);
    assert.notEqual(r.body.accountId, mine);
    assert.equal((await tradesOf(mine)).length, 0);
    assert.equal((await J.getAccount(userId, r.body.accountId)), null);
  });
});

describe("reports are idempotent and broker facts only", () => {
  test("the same report twice makes no duplicates", async () => {
    const deals = [deal({ position_id: 50 }), deal({ position_id: 50, type: 1, entry: 1, price: 1.11, profit: 1000 })];
    const history_orders = [{ ticket: deals[0].order, position_id: 50, sl: 1.09, tp: 1.13, symbol: "EURUSD", type: 0, state: 4, volume_initial: 1, volume_current: 0, price_open: 1.1, time_setup: T0, time_done: T0 }];
    const id = await report({ deals, history_orders }, 2001);
    const before = await counts(id);
    assert.deepEqual(before, { trades: 1, executions: 2, orders: 1 });
    await report({ deals, history_orders }, 2001);
    assert.deepEqual(await counts(id), before);
  });

  test("results go through the engine, with costs as costs and the broker's specs", async () => {
    const deals = [deal({ position_id: 51, commission: -3 }), deal({ position_id: 51, type: 1, entry: 1, price: 1.11, profit: 1000, commission: -3, swap: -1.5 })];
    const history_orders = [{ ticket: deals[0].order, position_id: 51, sl: 1.09, tp: 0, symbol: "EURUSD", type: 0, state: 4, volume_initial: 1, volume_current: 0, price_open: 1.1, time_setup: T0, time_done: T0 }];
    const id = await report({ deals, history_orders }, 2002);
    const [t] = await tradesOf(id);
    assert.deepEqual([t.source, t.brokerPositionId, t.multiplier, t.commission, t.swap, t.grossPnl, t.pnl], ["mt5", "51", 100000, 6, 1.5, 1000, 992.5]);
    assert.deepEqual([t.stopPrice, t.riskAmount, t.rMultiple, t.status], [1.09, 1000, 0.99, "closed"]);
    assert.equal((await J.listInstruments(userId, id))[0].source, "mt5");
  });

  test("stale quotes with markets shut never move stored times, and a confirmed clock change re-reads every stored deal", async () => {
    const id = await report({ deals: [deal({ position_id: 154, time: T0 + 7200 })] }, 2099);
    const stored = async () => (await one<{ executed_at: string }>("SELECT executed_at FROM executions WHERE account_id = ?", id))!.executed_at;
    const first = await stored();
    // A Saturday: the newest quote is hours old, and stays the same each report.
    for (let i = 0; i < 5; i++) await report({ quote_time: T0 - 32400, utc_now: T0 }, 2099);
    assert.equal(await stored(), first);
    // The broker really moved to +3h: three reports with quotes moving on, and none carrying the old deal.
    for (let i = 0; i < 3; i++) await report({ quote_time: T0 + 10800 + i * 60, utc_now: T0 + i * 60 }, 2099);
    assert.equal(await stored(), new Date((T0 + 7200 - 10800) * 1000 + (Date.parse(first) % 1000)).toISOString());
  });

  test("broker clock offset is taken off the stored times", async () => {
    const id = await report({ deals: [deal({ position_id: 52, time: T0 + 7200 })] }, 2003);
    assert.equal((await tradesOf(id))[0].openedAt, new Date(T0 * 1000).toISOString());
  });

  test("user notes and a user's stop survive later reports", async () => {
    const open = deal({ position_id: 53 });
    const id = await report({ deals: [open] }, 2004);
    const t = (await tradesOf(id))[0];
    await J.updateTrade(userId, t.id, { ...t, notes: "my note", lessons: "a lesson", setup: "Breakout", stopPrice: 1.05, grade: "A", mistakes: ["late_exit"], tags: ["keep"], executions: null });
    await report({ deals: [deal({ position_id: 53, type: 1, entry: 1, price: 1.12, profit: 2000 })] }, 2004);
    const after = (await J.getTrade(userId, t.id))!;
    assert.deepEqual([after.notes, after.lessons, after.setup, after.grade, after.tags, after.mistakes, after.stopPrice, after.pnl], ["my note", "a lesson", "Breakout", "A", ["keep"], ["late_exit"], 1.05, 1996]);
  });

  test("a later batch updates the same trade, even when its opening deal came in an earlier one", async () => {
    const id = await report({ deals: [deal({ position_id: 54, volume: 2 })] }, 2005);
    const [{ id: tradeId }] = await tradesOf(id);
    await report({ deals: [deal({ position_id: 54, type: 1, entry: 1, volume: 0.5, price: 1.11, profit: 500 })] }, 2005);
    let [t] = await tradesOf(id);
    assert.deepEqual([t.id, t.status, t.remainingQty], [tradeId, "partial", 1.5]);
    await report({ deals: [deal({ position_id: 54, type: 1, entry: 1, volume: 1.5, price: 1.12, profit: 3000 })] }, 2005);
    [t] = await tradesOf(id);
    assert.deepEqual([t.id, t.status, t.grossPnl, (await tradesOf(id)).length, (await counts(id)).executions], [tradeId, "closed", 3500, 1, 3]);
  });

  test("a netting reversal makes two trades and survives a repeat", async () => {
    const deals = [deal({ position_id: 55, volume: 1 }), deal({ position_id: 55, type: 1, entry: 2, volume: 1.5, price: 1.2, profit: 10000, commission: -6 })];
    const id = await report({ deals }, 2006);
    await report({ deals }, 2006);
    assert.deepEqual(await counts(id), { trades: 2, executions: 3, orders: 0 });
    const [newer, older] = (await tradesOf(id)).sort((a, b) => b.id - a.id);
    assert.deepEqual([older.side, older.status, newer.side, newer.status, newer.quantity], ["long", "closed", "short", "open", 0.5]);
  });

  test("a soft-deleted trade stays deleted", async () => {
    const open = deal({ position_id: 56 });
    const id = await report({ deals: [open] }, 2007);
    await J.setTradesDeleted(userId, [(await tradesOf(id))[0].id], true);
    await report({ deals: [open] }, 2007);
    assert.equal((await tradesOf(id)).length, 0);
  });

  test("a cut-off position is skipped and reported, and no trade is invented", async () => {
    const id = await report({ deals: [deal({ position_id: 57, type: 1, entry: 1, profit: 9 })] }, 2008);
    assert.equal((await counts(id)).trades, 0);
    assert.match((await R.getConnection(userId, id))!.syncNote!, /incomplete: #57/);
  });

  test("a symbol with no spec gets no made-up risk", async () => {
    const deals = [deal({ position_id: 58, symbol: "NOSPEC" })];
    const history_orders = [{ ticket: deals[0].order, position_id: 58, sl: 1.0, tp: 0, symbol: "NOSPEC", type: 0, state: 4, volume_initial: 1, volume_current: 0, price_open: 1.1, time_setup: T0, time_done: T0 }];
    const id = await report({ deals, history_orders }, 2009);
    const [t] = await tradesOf(id);
    assert.deepEqual([t.stopPrice, t.riskAmount], [null, null]);
    assert.match((await R.getConnection(userId, id))!.syncNote!, /No contract size/);
  });

  test("an MT4 report (each closed order as its opening and closing deal, no orders) makes the same trade", async () => {
    // Exactly what JournalSync.mq4 sends for sell ticket 123456: deal tickets are the order ticket x2 and x2+1.
    const mt4 = (closing: boolean): RawDeal => ({
      ticket: 123456 * 2 + (closing ? 1 : 0), order: 123456, time: closing ? T0 + 3600 : T0, time_msc: (closing ? T0 + 3600 : T0) * 1000,
      type: closing ? 0 : 1, entry: closing ? 1 : 0, position_id: 123456, volume: 1, price: closing ? 1.095 : 1.1,
      commission: closing ? 0 : -7, swap: closing ? -1.5 : 0, profit: closing ? 500 : 0, fee: 0, symbol: "EURUSD", sl: closing ? 0 : 1.105, tp: 0,
    });
    const open = { identifier: 123457, symbol: "EURUSD", type: 0, volume: 0.5, price_open: 1.1, price_current: 1.101, sl: 0, tp: 0, swap: 0, profit: 50, time: T0, time_msc: T0 * 1000 };
    const id = await report({ deals: [mt4(false), mt4(true)], positions: [open] }, 2020);
    await report({ deals: [mt4(false), mt4(true)], positions: [open] }, 2020);
    const trades = await tradesOf(id);
    assert.equal(trades.length, 1);
    const [t] = trades;
    assert.deepEqual([t.side, t.status, t.brokerPositionId, t.entryPrice, t.exitPrice, t.stopPrice], ["short", "closed", "123456", 1.1, 1.095, 1.105]);
    assert.deepEqual([t.commission, t.swap, t.grossPnl, t.pnl], [7, 1.5, 500, 491.5]);
    assert.equal((await R.listOpenPositions(id)).length, 1);
  });

  test("open positions are replaced on each report", async () => {
    const pos = (identifier: number) => ({ identifier, symbol: "EURUSD", type: 1, volume: 1, price_open: 1.1, price_current: 1.09, sl: 0, tp: 0, swap: -1, profit: 100, time: T0, time_msc: T0 * 1000 });
    const id = await report({ positions: [pos(1), pos(2)] }, 2010);
    assert.equal((await R.listOpenPositions(id)).length, 2);
    await report({ positions: [pos(3)] }, 2010);
    const rows = (await R.listOpenPositions(id)) as { broker_position_id: string; side: string; stop_loss: number | null }[];
    assert.deepEqual(rows.map((r) => [r.broker_position_id, r.side, r.stop_loss]), [["3", "short", null]]);
  });

  test("stale rule: no report for two minutes, or a failed last attempt", () => {
    const now = Date.parse("2026-01-01T12:00:00Z");
    assert.equal(R.isStale("2026-01-01T11:59:00Z", null, null, R.HEARTBEAT_SECONDS, now), false);
    assert.equal(R.isStale("2026-01-01T11:57:00Z", null, null, R.HEARTBEAT_SECONDS, now), true);
    assert.equal(R.isStale(null, null, null, R.HEARTBEAT_SECONDS, now), true);
    assert.equal(R.isStale("2026-01-01T11:59:30Z", "2026-01-01T11:59:50Z", "failed", R.HEARTBEAT_SECONDS, now), true);
  });
});

for (const file of ["JournalSync.mq5", "JournalSync.mq4"])
describe(`read-only and no-password guarantees in ${file}`, () => {
  const ea = readFileSync(path.join(process.cwd(), "public", "connectors", file), "utf8");
  // Comments out, so a word in the explanation can't hide or fake a call. Not "https://" inside a string.
  const code = ea.replace(/^\s*\/\/.*$/gm, "").replace(/\s\/\/ .*$/gm, "");

  test("the connector holds no trading call and no password handling", () => {
    // Whole call names: MT4's OrderClosePrice() and OrderCloseTime() only read.
    assert.ok(!/\b(OrderSend|OrderSendAsync|OrderClose|OrderCloseBy|OrderModify|OrderDelete|PositionClose|PositionModify)\s*\(|CTrade|Trade\.mqh/.test(code));
    assert.ok(!/password/i.test(code));
  });

  test("the connector sends only to the address it's given, with the token, over HTTPS", () => {
    assert.equal((code.match(/WebRequest\(/g) ?? []).length, 1);
    assert.match(code, /Authorization: Bearer " \+ ConnectorToken/);
    assert.match(code, /StringFind\(JournalAddress, "https:\/\/"\) != 0/);
  });
});

describe("the server keeps no broker password", () => {

  test("nothing on the server keeps an MT5 password any more", () => {
    const repo = readFileSync(path.join(process.cwd(), "src", "lib", "server", "repo", "mt5.ts"), "utf8");
    assert.ok(!/password|cipher|decrypt/i.test(repo));
  });
});

describe("daily prices from the connector", () => {
  const DAY = 86_400;
  const bar = (i: number, c: number): [number, number, number, number, number] => [T0 - (10 - i) * DAY, c, c + 0.01, c - 0.01, c];

  test("bars for the Market page's markets are kept for this user only, and impossible bars and other symbols are skipped", async () => {
    const r = await send({ server: SERVER, payload: payload({ bars: [
      { symbol: "XAUUSD.m", rates: [bar(1, 2000), bar(2, 2010), [T0, 2000, 1990, 2005, 2001]] },
      { symbol: "AAPL", rates: [bar(1, 200)] },
    ] }, 3001) });
    assert.equal(r.status, 200);
    assert.equal((r.body as { barsKept?: number }).barsKept, 2, "the bar with high below low is dropped");
    const mine = await all<{ symbol: string; close: number }>("SELECT symbol, close FROM user_price_bars WHERE user_id = ? ORDER BY time", userId);
    assert.deepEqual(mine.map((b) => [b.symbol, b.close]), [["XAUUSD", 2000], ["XAUUSD", 2010]]);
    assert.equal((await all("SELECT 1 FROM user_price_bars WHERE user_id = ?", otherUserId)).length, 0);
    // Sent again with a corrected close: updated, not duplicated.
    await send({ server: SERVER, payload: payload({ bars: [{ symbol: "XAUUSD", rates: [bar(2, 2011)] }] }, 3001) });
    assert.deepEqual((await all<{ close: number }>("SELECT close FROM user_price_bars WHERE user_id = ? ORDER BY time", userId)).map((b) => b.close), [2000, 2011]);
    assert.ok((await J.exportAll(userId)).priceBars.length === 2, "in the data export");
  });

  test("too many bars or a malformed bar refuses the report", async () => {
    const tooMany = Array.from({ length: 4001 }, (_, i) => bar(i, 1.1));
    assert.equal((await send({ server: SERVER, payload: payload({ bars: [{ symbol: "EURUSD", rates: tooMany }] }, 3002) })).status, 422);
    assert.equal((await send({ server: SERVER, payload: { ...payload({}, 3002), bars: [{ symbol: "EURUSD", rates: [[T0, "1.1", 1, 1, 1]] }] } })).status, 422);
  });

  test("deleting all data removes them", async () => {
    await J.deleteAllData(userId);
    assert.equal((await all("SELECT 1 FROM user_price_bars WHERE user_id = ?", userId)).length, 0);
  });
});
