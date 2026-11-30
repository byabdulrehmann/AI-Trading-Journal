import "server-only";
import { all, insert, now, one, run } from "../db";
import { classifySymbol, sessionFor } from "@/lib/domain/engine/instruments";
import { recalculateTrade, saveBrokerInstrument } from "./journal";
import { brokerOffsetSeconds, settleOffset, type OffsetCandidate, normalizeDeals, type NormalizedTrade, type RawDeal, type RawOrder } from "../mt5/normalize";
import type { SessionPayload } from "../mt5/payload";

type Row = Record<string, unknown>;

export type ConnectionState = "connected" | "disconnected" | "error";

/** The connector reports every minute; data older than two of those is no longer shown as current. */
export const HEARTBEAT_SECONDS = 60;

export interface ConnectionStatus {
  accountId: number;
  accountName: string;
  login: string;
  server: string;
  state: ConnectionState;
  /** No report for two minutes, or the last one failed. Never show these numbers as live. */
  stale: boolean;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  /** Seconds since the last successful sync, at the moment of this response. */
  dataAgeSeconds: number | null;
  syncNote: string | null;
  timeOffsetSeconds: number | null;
  balance: number | null;
  equity: number | null;
  margin: number | null;
  marginFree: number | null;
  marginLevel: number | null;
  floatingPnl: number | null;
  leverage: number | null;
  currency: string | null;
  broker: string | null;
  snapshotAt: string | null;
}

const STATUS_SELECT = `SELECT c.account_id, a.name AS account_name, c.login, c.server, c.status, c.last_attempt_at, c.last_success_at, c.last_error,
    c.balance, c.equity, c.margin, c.margin_free, c.margin_level, c.floating_pnl, c.leverage, c.currency, c.broker, c.snapshot_at,
    (SELECT j.error FROM sync_jobs j WHERE j.account_id = c.account_id AND j.status = 'ok' ORDER BY j.id DESC LIMIT 1) AS sync_note
  FROM mt5_connections c JOIN accounts a ON a.id = c.account_id`;

/** Pure, for testing: the rule for when numbers can no longer be shown as current. */
export function isStale(lastSuccessAt: string | null, lastAttemptAt: string | null, lastError: string | null, intervalSeconds: number, nowMs: number): boolean {
  if (!lastSuccessAt) return true;
  if (lastError && lastAttemptAt && lastAttemptAt >= lastSuccessAt) return true;
  return nowMs - Date.parse(lastSuccessAt) > intervalSeconds * 2000;
}

/** Per-account values with no column of their own. Not secret. */
interface Mt5Meta {
  offsetSeconds: number | null;
  /** A different offset seen lately, waiting to be confirmed. */
  offsetCandidate?: OffsetCandidate | null;
}

async function readMeta(accountId: number): Promise<Mt5Meta> {
  const r = (await one("SELECT value FROM settings WHERE key = ?", `mt5:${accountId}`)) as { value: string } | undefined;
  return r ? (JSON.parse(r.value) as Mt5Meta) : { offsetSeconds: null };
}

async function writeMeta(accountId: number, meta: Mt5Meta) {
  await run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", `mt5:${accountId}`, JSON.stringify(meta));
}

async function toStatus(r: Row): Promise<ConnectionStatus> {
  const accountId = r.account_id as number;
  const [lastSuccessAt, lastAttemptAt, lastError] = [r.last_success_at as string | null, r.last_attempt_at as string | null, r.last_error as string | null];
  const t = Date.now();
  const meta = await readMeta(accountId);
  return {
    accountId,
    accountName: r.account_name as string,
    login: r.login as string,
    server: r.server as string,
    state: r.status as ConnectionState,
    stale: isStale(lastSuccessAt, lastAttemptAt, lastError, HEARTBEAT_SECONDS, t),
    lastAttemptAt,
    lastSuccessAt,
    lastError,
    dataAgeSeconds: lastSuccessAt ? Math.max(0, Math.round((t - Date.parse(lastSuccessAt)) / 1000)) : null,
    syncNote: r.sync_note as string | null,
    timeOffsetSeconds: meta.offsetSeconds,
    balance: r.balance as number | null,
    equity: r.equity as number | null,
    margin: r.margin as number | null,
    marginFree: r.margin_free as number | null,
    marginLevel: r.margin_level as number | null,
    floatingPnl: r.floating_pnl as number | null,
    leverage: r.leverage as number | null,
    currency: r.currency as string | null,
    broker: r.broker as string | null,
    snapshotAt: r.snapshot_at as string | null,
  };
}

export async function listConnections(userId: number): Promise<ConnectionStatus[]> {
  return Promise.all(((await all(`${STATUS_SELECT} WHERE a.user_id = ? ORDER BY c.account_id`, userId)) as Row[]).map(toStatus));
}

export async function getConnection(userId: number, accountId: number): Promise<ConnectionStatus | null> {
  const r = (await one(`${STATUS_SELECT} WHERE a.user_id = ? AND c.account_id = ?`, userId, accountId)) as Row | undefined;
  return r ? await toStatus(r) : null;
}

export async function findAccountId(userId: number, login: string, server: string): Promise<number | null> {
  const r = (await one("SELECT c.account_id FROM mt5_connections c JOIN accounts a ON a.id = c.account_id WHERE a.user_id = ? AND c.login = ? AND c.server = ?", userId, login, server)) as { account_id: number } | undefined;
  return r?.account_id ?? null;
}

/** Records that this account reports through the connector. Idempotent. */
export async function ensureConnection(accountId: number, login: string, server: string) {
  await run(`INSERT INTO mt5_connections (account_id, login, server, status, created_at) VALUES (?, ?, ?, 'connected', ?)
      ON CONFLICT(account_id) DO NOTHING`, accountId, login, server, now());
}

export async function listOpenPositions(accountId: number) {
  return (await all("SELECT broker_position_id, symbol, side, volume, price_open, price_current, stop_loss, take_profit, swap, profit, opened_at, synced_at FROM open_positions WHERE account_id = ? ORDER BY opened_at DESC", accountId));
}

const JOBS_KEPT = 500;

export async function startJob(accountId: number, at: string): Promise<number> {
  return (await insert("INSERT INTO sync_jobs (account_id, started_at) VALUES (?, ?)", accountId, at));
}

export async function finishJob(jobId: number, accountId: number, status: "ok" | "failed", counts: Partial<ApplyResult>, error: string | null) {
  await run("UPDATE sync_jobs SET finished_at = ?, status = ?, deals_seen = ?, deals_new = ?, trades_created = ?, trades_updated = ?, error = ? WHERE id = ?", now(), status, counts.dealsSeen ?? 0, counts.dealsNew ?? 0, counts.tradesCreated ?? 0, counts.tradesUpdated ?? 0, error, jobId);
  await run("DELETE FROM sync_jobs WHERE account_id = ? AND id <= ?", accountId, jobId - JOBS_KEPT);
}

export interface ApplyResult {
  dealsSeen: number;
  dealsNew: number;
  tradesCreated: number;
  tradesUpdated: number;
  /** Plain-words remarks about skipped data, or null. */
  note: string | null;
}

const toIso = (seconds: number | null | undefined, offset: number) => (seconds ? new Date((seconds - offset) * 1000).toISOString() : null);
const level = (n: number | null | undefined) => (n ? n : null);

async function upsertOrders(accountId: number, orders: RawOrder[], offset: number, at: string) {
  const stmt = `INSERT INTO orders (account_id, broker_order_id, broker_position_id, symbol, type, state, volume_initial, volume_current, price_open, stop_loss, take_profit, time_setup, time_done, raw, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, broker_order_id) DO UPDATE SET broker_position_id = excluded.broker_position_id, symbol = excluded.symbol, type = excluded.type, state = excluded.state,
      volume_initial = excluded.volume_initial, volume_current = excluded.volume_current, price_open = excluded.price_open, stop_loss = excluded.stop_loss, take_profit = excluded.take_profit,
      time_setup = excluded.time_setup, time_done = excluded.time_done, raw = excluded.raw, updated_at = excluded.updated_at`;
  for (const o of orders) {
    const r = o as RawOrder & { symbol: string; type: number; state: number; volume_initial: number; volume_current: number; price_open: number; time_setup: number; time_done: number };
    await run(stmt, accountId, String(r.ticket), r.position_id ? String(r.position_id) : null, r.symbol, r.type, r.state, r.volume_initial, r.volume_current, r.price_open, level(r.sl), level(r.tp),
      toIso(r.time_setup, offset), toIso(r.time_done, offset), JSON.stringify(o), at);
  }
}

/**
 * A batch can cut a position in half, so stored deals and orders are merged back in. With `everything`, every stored
 * deal is read again: the broker's clock changed, so all their times move.
 */
async function mergeStored(accountId: number, payload: SessionPayload, everything: boolean) {
  const positionIds = [...new Set(payload.deals.filter((d) => d.position_id).map((d) => String(d.position_id)))];
  const stored = (everything
    ? await all("SELECT raw FROM executions WHERE account_id = ? AND raw IS NOT NULL", accountId)
    : await all("SELECT raw FROM executions WHERE account_id = ? AND raw IS NOT NULL AND broker_position_id IN (SELECT value FROM json_array_elements_text(?::json) AS e(value))", accountId, JSON.stringify(positionIds))) as { raw: string }[];
  const deals = new Map<number, RawDeal>(stored.map((r) => JSON.parse(r.raw) as RawDeal).map((d) => [d.ticket, d]));
  for (const d of payload.deals) deals.set(d.ticket, d);

  const orderIds = [...new Set([...deals.values()].map((d) => String(d.order)))];
  const orders = (await all("SELECT raw FROM orders WHERE account_id = ? AND raw IS NOT NULL AND broker_order_id IN (SELECT value FROM json_array_elements_text(?::json) AS e(value))", accountId, JSON.stringify(orderIds))) as { raw: string }[];
  return { deals: [...deals.values()], orders: orders.map((r) => JSON.parse(r.raw) as RawOrder) };
}

async function writeTrade(userId: number, accountId: number, t: NormalizedTrade, contractSize: number | null, at: string): Promise<{ created: boolean; newDeals: number }> {
  const first = t.fills[0];
  // Risk from a guessed contract size would be off by a huge factor, so without one there is no stop yet.
  const stop = contractSize === null ? null : t.stopPrice;
  const existing = (await one("SELECT id FROM trades WHERE account_id = ? AND source = 'mt5' AND source_key = ?", accountId, t.sourceKey)) as { id: number } | undefined;
  let tradeId: number;
  if (existing) {
    tradeId = existing.id;
    // Only broker facts. Annotations are never named here, and a stop the user entered is kept.
    (await run(`UPDATE trades SET multiplier = ?, commission = ?, swap = ?, other_fees = ?, broker_profit = ?, session = ?,
        stop_price = COALESCE(stop_price, ?), target_price = COALESCE(target_price, ?) WHERE id = ?`, contractSize ?? 1, t.commission, t.swap, t.otherFees, t.brokerProfit, sessionFor(first.executedAt), stop, t.targetPrice, tradeId));
  } else {
    tradeId = (await insert(`INSERT INTO trades (user_id, account_id, symbol, side, asset_class, session, opened_at, entry_price, quantity, multiplier, stop_price, target_price,
        commission, swap, other_fees, broker_profit, broker_position_id, source, source_key, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'mt5', ?, ?, ?)`, userId, accountId, t.symbol, t.side, classifySymbol(t.symbol), sessionFor(first.executedAt), first.executedAt, first.price, first.quantity, contractSize ?? 1, stop, t.targetPrice,
        t.commission, t.swap, t.otherFees, t.brokerProfit, t.positionId, t.sourceKey, at, at));
  }

  const known = new Set(((await all("SELECT broker_deal_id FROM executions WHERE trade_id = ?", tradeId)) as { broker_deal_id: string | null }[]).map((r) => r.broker_deal_id));
  const upsert = `INSERT INTO executions (trade_id, account_id, role, price, quantity, executed_at, commission, swap, fee, profit, source, broker_deal_id, broker_order_id, broker_position_id, raw, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'mt5', ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, broker_deal_id) WHERE broker_deal_id IS NOT NULL DO UPDATE SET trade_id = excluded.trade_id, role = excluded.role, price = excluded.price, quantity = excluded.quantity,
      executed_at = excluded.executed_at, commission = excluded.commission, swap = excluded.swap, fee = excluded.fee, profit = excluded.profit, raw = excluded.raw`;
  let newDeals = 0;
  for (const f of t.fills) {
    if (!known.has(f.brokerDealId)) newDeals++;
    await run(upsert, tradeId, accountId, f.role, f.price, f.quantity, f.executedAt, f.commission, f.swap, f.fee, f.profit, f.brokerDealId, f.brokerOrderId, f.brokerPositionId, f.raw, at);
  }
  // A deal the broker later cancelled drops out of the fills, so its row must go too.
  (await run("DELETE FROM executions WHERE trade_id = ? AND broker_deal_id IS NOT NULL AND broker_deal_id NOT IN (SELECT value FROM json_array_elements_text(?::json) AS e(value))", tradeId, JSON.stringify(t.fills.map((f) => f.brokerDealId))));
  if (newDeals > 0) (await run("UPDATE trades SET updated_at = ?, mae = NULL, mfe = NULL, excursion_note = NULL WHERE id = ?", at, tradeId));
  await recalculateTrade(tradeId);
  return { created: !existing, newDeals };
}

/**
 * Writes one session's data. Safe to run twice on the same payload, and the caller holds the
 * transaction. Trades take only broker facts here: annotation columns are never written.
 */
export async function applyPayload(userId: number, accountId: number, payload: SessionPayload, at: string): Promise<ApplyResult> {
  const previous = await readMeta(accountId);
  const measured = brokerOffsetSeconds(payload.quote_time, payload.utc_now);
  const settled = settleOffset(previous.offsetSeconds, previous.offsetCandidate, measured, payload.quote_time);
  const offset = settled.offset ?? 0;

  for (const s of Object.values(payload.symbols)) {
    await saveBrokerInstrument(accountId, {
      symbol: s.name,
      assetClass: classifySymbol(s.name),
      contractSize: s.trade_contract_size,
      digits: s.digits,
      point: s.point,
      tickSize: s.trade_tick_size,
      tickValue: s.trade_tick_value,
      pipSize: null,
      baseCurrency: s.currency_base,
      quoteCurrency: s.currency_profit,
      profitCurrency: s.currency_profit,
    });
  }

  await upsertOrders(accountId, [...payload.history_orders, ...payload.orders], offset, at);
  const merged = await mergeStored(accountId, payload, settled.changed);
  const normalized = normalizeDeals(merged.deals, merged.orders, offset);

  const specs = new Map(((await all("SELECT symbol, contract_size FROM instruments WHERE account_id = ?", accountId)) as { symbol: string; contract_size: number | null }[]).map((r) => [r.symbol, r.contract_size]));
  const result: ApplyResult = { dealsSeen: payload.deals.length, dealsNew: 0, tradesCreated: 0, tradesUpdated: 0, note: null };
  const noSpec = new Set<string>();
  for (const t of normalized.trades) {
    const size = specs.get(t.symbol) ?? null;
    if (size === null) noSpec.add(t.symbol);
    const { created, newDeals } = await writeTrade(userId, accountId, t, size, at);
    result.dealsNew += newDeals;
    if (created) result.tradesCreated++;
    else if (newDeals > 0) result.tradesUpdated++;
  }

  await run("DELETE FROM open_positions WHERE account_id = ?", accountId);
  const addPosition = `INSERT INTO open_positions (account_id, broker_position_id, symbol, side, volume, price_open, price_current, stop_loss, take_profit, swap, profit, opened_at, synced_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
  for (const p of payload.positions) {
    await run(addPosition, accountId, String(p.identifier), p.symbol, p.type === 0 ? "long" : "short", p.volume, p.price_open, p.price_current, level(p.sl), level(p.tp), p.swap, p.profit, toIso(p.time_msc ? p.time_msc / 1000 : p.time, offset), at);
  }

  const a = payload.account;
  await run(`UPDATE mt5_connections SET status = 'connected', last_attempt_at = ?, last_success_at = ?, last_error = NULL,
      balance = ?, equity = ?, margin = ?, margin_free = ?, margin_level = ?, floating_pnl = ?, leverage = ?, currency = ?, broker = ?, margin_mode = ?, snapshot_at = ? WHERE account_id = ?`, at, at, a.balance, a.equity, a.margin, a.margin_free, a.margin_level, a.profit, a.leverage, a.currency, a.company, a.margin_mode, at, accountId);
  await writeMeta(accountId, { offsetSeconds: settled.offset, offsetCandidate: settled.candidate });

  const notes = [
    normalized.incomplete.length && `${normalized.incomplete.length} position(s) skipped because their history is incomplete: ${normalized.incomplete.map((i) => `#${i.positionId}`).slice(0, 10).join(", ")}.`,
    normalized.cancelled.length && `The broker cancelled deals on position(s) ${[...new Set(normalized.cancelled)].slice(0, 10).map((p) => `#${p}`).join(", ")}. Please review those trades.`,
    noSpec.size && `No contract size from the broker for ${[...noSpec].join(", ")}, so risk and R are blank on those trades.`,
    measured === null && previous.offsetSeconds === null && "Broker time offset unknown, so times are shown as the broker reported them.",
    settled.changed && "The broker's clock changed, so every stored trade's times were read again.",
  ].filter(Boolean);
  result.note = notes.length ? notes.join(" ") : null;
  return result;
}
