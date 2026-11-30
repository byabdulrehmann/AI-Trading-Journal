import "server-only";
import { z } from "zod";
import { MAX_SESSION_BARS, WARMUP_BARS, advance, orderProblem, resolveExit } from "@/lib/domain/backtest";
import { TIMEFRAME_SECONDS, type Bar, type BarMarker, type Timeframe } from "@/lib/domain/bars";
import { excursions } from "@/lib/domain/metrics";
import { TradeInput, type Trade } from "@/lib/domain/types";
import { all, insert, now, one, run, tx } from "./db";
import { priceBars } from "./market/bars";
import { parsePair, standardContractSize } from "@/lib/domain/engine/instruments";
import { createAccount, createTrade, getTrade, listAccounts, listInstruments, listTrades, saveBrokerInstrument, updateTrade } from "./repo/journal";
import { getSettings } from "./repo/settings";

export const SessionInput = z
  .object({
    name: z.string().trim().min(1, "Name is required").max(60),
    symbol: z.string().trim().min(1, "Symbol is required").max(20).toUpperCase(),
    // Daily bars are for the Market scorecard only; a replay steps through intraday ones.
    timeframe: z.enum(["M1", "M5", "M15", "H1"]),
    start: z.iso.datetime(),
    end: z.iso.datetime(),
    startingBalance: z.number().min(0, "Balance can't be negative").max(1e12),
    strategy: z.string().trim().max(60).default(""),
  })
  .superRefine((s, ctx) => {
    const [a, b] = [Date.parse(s.start), Date.parse(s.end)];
    if (b <= a) ctx.addIssue({ code: "custom", path: ["end"], message: "The end must be after the start." });
    if (b > Date.now()) ctx.addIssue({ code: "custom", path: ["end"], message: "A backtest runs on past prices, so the end can't be in the future." });
    const bars = (b - a) / 1000 / TIMEFRAME_SECONDS[s.timeframe];
    if (bars > MAX_SESSION_BARS) ctx.addIssue({ code: "custom", path: ["end"], message: `That's about ${Math.round(bars).toLocaleString("en-US")} bars. Keep a session under ${MAX_SESSION_BARS.toLocaleString("en-US")}: a shorter range or a longer timeframe.` });
  });

export const OrderInput = z.object({
  side: z.enum(["long", "short"]),
  quantity: z.number().positive("Size must be above 0").max(1e9),
  stopPrice: z.number().positive().nullable().default(null),
  targetPrice: z.number().positive().nullable().default(null),
  note: z.string().max(2000).default(""),
});

interface Row {
  id: number;
  account_id: number;
  price_account_id: number | null;
  symbol: string;
  timeframe: Timeframe;
  start_time: number;
  end_time: number;
  cursor_time: number;
  strategy: string;
  created_at: string;
  updated_at: string;
  name: string;
  currency: string;
  starting_balance: number;
}

export interface BacktestSession {
  id: number;
  accountId: number;
  name: string;
  symbol: string;
  timeframe: Timeframe;
  start: string;
  end: string;
  cursor: string;
  currency: string;
  startingBalance: number;
  strategy: string;
  updatedAt: string;
  trades: number;
  open: number;
  netPnl: number;
}

const SELECT = `SELECT s.*, a.name, a.currency, a.starting_balance FROM backtest_sessions s JOIN accounts a ON a.id = s.account_id`;
const iso = (t: number) => new Date(t * 1000).toISOString();
const seconds = (v: string) => Math.floor(Date.parse(v) / 1000);

async function toSession(r: Row): Promise<BacktestSession> {
  const c = (await one("SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN status != 'closed' THEN 1 ELSE 0 END), 0) AS open, COALESCE(SUM(CASE WHEN status = 'closed' AND pnl_status = 'ok' THEN net_pnl ELSE 0 END), 0) AS net FROM trades WHERE account_id = ? AND deleted_at IS NULL", r.account_id)) as { n: number; open: number; net: number };
  return {
    id: r.id, accountId: r.account_id, name: r.name, symbol: r.symbol, timeframe: r.timeframe, start: iso(r.start_time), end: iso(r.end_time), cursor: iso(r.cursor_time),
    currency: r.currency, startingBalance: r.starting_balance, strategy: r.strategy, updatedAt: r.updated_at,
    trades: c.n, open: c.open, netPnl: c.net,
  };
}

const row = async (userId: number, id: number) => (await one(`${SELECT} WHERE s.id = ? AND s.user_id = ?`, id, userId)) as unknown as Row | undefined;

export async function listSessions(userId: number): Promise<BacktestSession[]> {
  return Promise.all(((await all(`${SELECT} WHERE s.user_id = ? ORDER BY s.updated_at DESC`, userId)) as unknown as Row[]).map(toSession));
}

export async function getSession(userId: number, id: number): Promise<BacktestSession | null> {
  const r = await row(userId, id);
  return r ? await toSession(r) : null;
}

async function sessionBars(_userId: number, r: Row): Promise<{ ok: true; bars: Bar[]; source: string } | { ok: false; reason: string }> {
  const from = r.start_time - WARMUP_BARS * TIMEFRAME_SECONDS[r.timeframe];
  return priceBars(r.symbol, r.timeframe, from, r.end_time);
}

/** The user's own spec for a symbol, from whichever of their accounts last saw it. */
async function ownSpec(userId: number, symbol: string) {
  for (const a of await listAccounts(userId)) {
    if (a.source === "backtest") continue;
    const spec = (await listInstruments(userId, a.id)).find((i) => i.symbol === symbol);
    if (spec) return spec;
  }
  return undefined;
}

/** The last bar before the start, so the session opens on the warm-up and nothing after it. */
const startCursor = (bars: Bar[], start: number) => [...bars].reverse().find((b) => b.t < start)?.t ?? bars[0].t;

/**
 * A new session on the market's past prices. Its trades go in an account of its own, so every report works on them,
 * and they stay out of live figures. Contract and currency come from the user's own spec for the symbol when they've
 * traded it, otherwise a standard lot in the pair's quote currency.
 */
export async function createSession(userId: number, input: z.output<typeof SessionInput>): Promise<{ ok: true; session: BacktestSession } | { ok: false; reason: string }> {
  const step = TIMEFRAME_SECONDS[input.timeframe];
  const [start, end] = [seconds(input.start), seconds(input.end)];
  const answer = await priceBars(input.symbol, input.timeframe, start - WARMUP_BARS * step, end);
  if (!answer.ok) return answer;
  if (!answer.bars.some((b) => b.t >= start)) return { ok: false, reason: `${answer.source} has no ${input.symbol} prices in that range.` };
  const spec = await ownSpec(userId, input.symbol);
  const currency = spec?.profitCurrency ?? parsePair(input.symbol)?.quote ?? "USD";
  const id = await tx(async () => {
    const account = await createAccount(userId, { name: input.name, broker: "Backtest", currency, startingBalance: input.startingBalance }, { source: "backtest" });
    if (spec) await saveBrokerInstrument(account.id, spec);
    return (await insert("INSERT INTO backtest_sessions (user_id, account_id, price_account_id, symbol, timeframe, start_time, end_time, cursor_time, strategy, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", userId, account.id, null, input.symbol, input.timeframe, start, end, startCursor(answer.bars, start), input.strategy, now(), now()));
  });
  return { ok: true, session: (await getSession(userId, id))! };
}

async function saveExcursion(t: Trade, bars: Bar[], step: number) {
  if (!t.closedAt) return;
  const [open, close] = [seconds(t.openedAt), seconds(t.closedAt)];
  const held = bars.filter((b) => b.t + step > open && b.t <= close).map((b) => ({ high: b.h, low: b.l }));
  const e = excursions(t.side, t.entryPrice, held);
  if (e) (await run("UPDATE trades SET mae = ?, mfe = ?, excursion_note = ? WHERE id = ?", e.mae, e.mfe, `${step / 60}m bars`, t.id));
}

async function closeAt(userId: number, t: Trade, at: number, price: number, reason: string, bars: Bar[], step: number) {
  const closed = await updateTrade(userId, t.id, { ...t, executions: null, closedAt: iso(at), exitPrice: price, exitReason: t.exitReason || reason });
  if (closed) await saveExcursion(closed, bars, step);
}

export interface SessionView {
  session: BacktestSession;
  /** Up to the cursor only: the page never receives a price it hasn't reached. */
  bars: Bar[];
  markers: BarMarker[];
  trades: Trade[];
  atEnd: boolean;
  reason: string | null;
  /** Where the prices come from, shown with them. */
  source: string | null;
}

export async function sessionView(userId: number, id: number): Promise<SessionView | null> {
  const r = await row(userId, id);
  if (!r) return null;
  const answer = await sessionBars(userId, r);
  const trades = await listTrades(userId, { accountId: r.account_id });
  const bars = answer.ok ? answer.bars.filter((b) => b.t <= r.cursor_time) : [];
  const markers = trades.flatMap((t) => (t.executions ?? []).filter((e) => seconds(e.executedAt) <= r.cursor_time + TIMEFRAME_SECONDS[r.timeframe]).map((e) => ({ t: seconds(e.executedAt), role: e.role, side: t.side, price: e.price, quantity: e.quantity, tradeId: t.id })));
  return { session: await toSession(r), bars, markers, trades, atEnd: answer.ok ? r.cursor_time >= answer.bars.at(-1)!.t : false, reason: answer.ok ? null : answer.reason, source: answer.ok ? answer.source : null };
}

type Outcome = { ok: true } | { ok: false; reason: string; status?: number };

/** Moves forward, closing anything whose stop or target the new bars reach. */
export async function stepSession(userId: number, id: number, count: number): Promise<Outcome> {
  const r = await row(userId, id);
  if (!r) return { ok: false, reason: "Session not found.", status: 404 };
  const answer = await sessionBars(userId, r);
  if (!answer.ok) return answer;
  const step = TIMEFRAME_SECONDS[r.timeframe];
  const to = advance(answer.bars, r.cursor_time, count);
  // Each close is its own transaction. Stopped halfway, the next step finds the rest again: nothing closes twice.
  for (const t of (await listTrades(userId, { accountId: r.account_id })).filter((x) => x.status !== "closed")) {
    const exit = resolveExit({ side: t.side, entry: t.entryPrice, stop: t.stopPrice, target: t.targetPrice, openedAt: seconds(t.openedAt) }, answer.bars, to);
    if (exit) await closeAt(userId, t, exit.t, exit.price, exit.reason === "stop" ? (exit.bothInBar ? "Stop reached (stop and target in one bar: stop assumed first)" : "Stop reached") : "Target reached", answer.bars, step);
  }
  await run("UPDATE backtest_sessions SET cursor_time = ?, updated_at = ? WHERE id = ?", to, now(), id);
  return { ok: true };
}

/** Fills at the close of the bar the session is on, the last price it has seen. */
export async function placeOrder(userId: number, id: number, o: z.output<typeof OrderInput>): Promise<Outcome & { tradeId?: number }> {
  const r = await row(userId, id);
  if (!r) return { ok: false, reason: "Session not found.", status: 404 };
  const answer = await sessionBars(userId, r);
  if (!answer.ok) return answer;
  const bar = answer.bars.find((b) => b.t === r.cursor_time);
  if (!bar) return { ok: false, reason: "The session's current bar isn't in the prices any more." };
  if (r.cursor_time >= answer.bars.at(-1)!.t) return { ok: false, reason: "The session has reached its end, so no new trades can open." };
  const problem = orderProblem(o.side, bar.c, o.stopPrice, o.targetPrice);
  if (problem) return { ok: false, reason: problem, status: 422 };
  const spec = (await listInstruments(userId, r.account_id)).find((i) => i.symbol === r.symbol);
  const fees = (await getSettings(userId)).feeDefaults;
  const t = await createTrade(userId, TradeInput.parse({
    accountId: r.account_id, symbol: r.symbol, side: o.side, openedAt: iso(r.cursor_time + TIMEFRAME_SECONDS[r.timeframe] - 1), entryPrice: bar.c, quantity: o.quantity,
    multiplier: spec?.contractSize ?? standardContractSize(r.symbol) ?? 1, stopPrice: o.stopPrice, targetPrice: o.targetPrice, commission: fees.commission, otherFees: fees.otherFees, strategy: r.strategy, entryReason: o.note,
  }), { source: "backtest" });
  await run("UPDATE backtest_sessions SET updated_at = ? WHERE id = ?", now(), id);
  return { ok: true, tradeId: t.id };
}

export async function closePosition(userId: number, id: number, tradeId: number): Promise<Outcome> {
  const r = await row(userId, id);
  if (!r) return { ok: false, reason: "Session not found.", status: 404 };
  const t = await getTrade(userId, tradeId);
  if (!t || t.accountId !== r.account_id) return { ok: false, reason: "That trade isn't in this session.", status: 404 };
  if (t.status === "closed") return { ok: false, reason: "That trade is already closed.", status: 409 };
  const answer = await sessionBars(userId, r);
  if (!answer.ok) return answer;
  const bar = answer.bars.find((b) => b.t === r.cursor_time);
  if (!bar) return { ok: false, reason: "The session's current bar isn't in the prices any more." };
  const step = TIMEFRAME_SECONDS[r.timeframe];
  await closeAt(userId, t, r.cursor_time + step - 1, bar.c, "Closed by hand", answer.bars, step);
  return { ok: true };
}

/** The session, its account and its trades. Files attached to its trades go too. */
export async function deleteSession(userId: number, id: number): Promise<string[] | null> {
  const r = await row(userId, id);
  if (!r) return null;
  const files = ((await all("SELECT a.stored_name FROM attachments a JOIN trades t ON t.id = a.trade_id WHERE t.account_id = ?", r.account_id)) as { stored_name: string }[]).map((f) => f.stored_name);
  await run("DELETE FROM accounts WHERE id = ? AND user_id = ?", r.account_id, userId);
  return files;
}

/** The session a backtest trade belongs to, for its price chart. */
export async function barsForBacktestTrade(userId: number, t: Trade): Promise<{ bars: Bar[]; timeframe: Timeframe; source: string } | null> {
  const r = (await one(`${SELECT} WHERE s.account_id = ? AND s.user_id = ?`, t.accountId, userId)) as Row | undefined;
  if (!r) return null;
  const answer = await sessionBars(userId, r);
  return answer.ok ? { bars: answer.bars.filter((b) => b.t <= r.cursor_time), timeframe: r.timeframe, source: answer.source } : null;
}
