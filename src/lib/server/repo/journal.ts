import "server-only";
import { randomUUID } from "node:crypto";
import { all, insert, now, one, run, tx } from "../db";
import { removeFiles } from "../storage";
import { audit } from "./audit";
import { applyRules } from "../autotag";
import { getSettings } from "./settings";
import type { Account, AccountInput, Attachment, Execution, Trade, TradeData, TradeSource } from "@/lib/domain/types";
import { classifySymbol, sessionFor, type AssetClass } from "@/lib/domain/engine/instruments";
import { computePosition, type Fill } from "@/lib/domain/engine/position";

type Row = Record<string, unknown>;

// ---------- accounts ----------

function toAccount(r: Row): Account {
  return {
    id: r.id as number,
    name: r.name as string,
    broker: r.broker as string,
    currency: r.currency as string,
    startingBalance: r.starting_balance as number,
    archived: r.archived === 1,
    source: (r.source as Account["source"]) ?? "manual",
    createdAt: r.created_at as string,
  };
}

export async function listAccounts(userId: number, includeArchived = true): Promise<Account[]> {
  const rows = (await all(`SELECT * FROM accounts WHERE user_id = ? ${includeArchived ? "" : "AND archived = 0"} ORDER BY archived, id`, userId)) as Row[];
  return rows.map(toAccount);
}

export async function getAccount(userId: number, id: number): Promise<Account | null> {
  const r = (await one("SELECT * FROM accounts WHERE id = ? AND user_id = ?", id, userId)) as Row | undefined;
  return r ? toAccount(r) : null;
}

export async function createAccount(userId: number, a: AccountInput, opts: { source?: Account["source"] } = {}): Promise<Account> {
  const res = await insert("INSERT INTO accounts (user_id, name, broker, currency, starting_balance, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", userId, a.name, a.broker, a.currency, a.startingBalance, opts.source ?? "manual", now());
  return await getAccount(userId, res) as Account;
}

export async function updateAccount(userId: number, id: number, a: Partial<AccountInput> & { archived?: boolean }): Promise<Account | null> {
  const cur = await getAccount(userId, id);
  if (!cur) return null;
  const next = { ...cur, ...a };
  await run("UPDATE accounts SET name = ?, broker = ?, currency = ?, starting_balance = ?, archived = ? WHERE id = ? AND user_id = ?", next.name, next.broker, next.currency, next.startingBalance, next.archived ? 1 : 0, id, userId);
  await recalculateAccount(id);
  return getAccount(userId, id);
}

export async function ensureDefaultAccount(userId: number): Promise<Account> {
  const usable = (await listAccounts(userId, false)).filter((a) => a.source !== "backtest");
  if (usable[0]) return usable[0];
  return createAccount(userId, { name: "Main account", broker: "", currency: "USD", startingBalance: 0 });
}

// ---------- strategies, tags, instruments ----------

async function strategyId(userId: number, name: string): Promise<number | null> {
  if (!name) return null;
  await run("INSERT INTO strategies (user_id, name, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING", userId, name, now());
  return ((await one("SELECT id FROM strategies WHERE user_id = ? AND name = ?", userId, name)) as { id: number }).id;
}

export async function listStrategies(userId: number) {
  return (await all("SELECT id, name, description FROM strategies WHERE user_id = ? ORDER BY name", userId)) as { id: number; name: string; description: string }[];
}

async function setTags(userId: number, tradeId: number, names: string[], kind: "custom" | "strategy") {
  await run("DELETE FROM trade_tags WHERE trade_id = ? AND tag_id IN (SELECT id FROM tags WHERE kind = ?)", tradeId, kind);
  for (const name of new Set(names)) {
    await run("INSERT INTO tags (user_id, name, kind) VALUES (?, ?, ?) ON CONFLICT DO NOTHING", userId, name, kind);
    const tag = (await one("SELECT id FROM tags WHERE user_id = ? AND name = ? AND kind = ?", userId, name, kind)) as { id: number };
    await run("INSERT INTO trade_tags (trade_id, tag_id) VALUES (?, ?) ON CONFLICT DO NOTHING", tradeId, tag.id);
  }
}

export interface InstrumentSpec {
  symbol: string;
  assetClass: AssetClass;
  contractSize: number | null;
  digits: number | null;
  point: number | null;
  tickSize: number | null;
  tickValue: number | null;
  pipSize: number | null;
  baseCurrency: string | null;
  quoteCurrency: string | null;
  profitCurrency: string | null;
  source: "user" | "mt5";
}

function toInstrument(r: Row): InstrumentSpec {
  return {
    symbol: r.symbol as string,
    assetClass: r.asset_class as AssetClass,
    contractSize: r.contract_size as number | null,
    digits: r.digits as number | null,
    point: r.point as number | null,
    tickSize: r.tick_size as number | null,
    tickValue: r.tick_value as number | null,
    pipSize: r.pip_size as number | null,
    baseCurrency: r.base_currency as string | null,
    quoteCurrency: r.quote_currency as string | null,
    profitCurrency: r.profit_currency as string | null,
    source: r.source as "user" | "mt5",
  };
}

export async function listInstruments(userId: number, accountId: number): Promise<InstrumentSpec[]> {
  if (!await getAccount(userId, accountId)) return [];
  return ((await all("SELECT * FROM instruments WHERE account_id = ? ORDER BY symbol", accountId)) as Row[]).map(toInstrument);
}

/** Remembers what the user entered for a symbol, without touching a spec the broker reported. */
async function rememberInstrument(accountId: number, symbol: string, assetClass: AssetClass, contractSize: number) {
  await run(
      `INSERT INTO instruments (account_id, symbol, asset_class, contract_size, source, updated_at) VALUES (?, ?, ?, ?, 'user', ?)
       ON CONFLICT(account_id, symbol) DO UPDATE SET contract_size = excluded.contract_size, asset_class = excluded.asset_class, updated_at = excluded.updated_at
       WHERE instruments.source = 'user'`,
    accountId, symbol, assetClass, contractSize, now());
}

/** For the MT5 sync: broker specs always win over what was typed. */
export async function saveBrokerInstrument(accountId: number, s: Omit<InstrumentSpec, "source">) {
  await run(
      `INSERT INTO instruments (account_id, symbol, asset_class, contract_size, digits, point, tick_size, tick_value, pip_size, base_currency, quote_currency, profit_currency, source, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'mt5', ?)
       ON CONFLICT(account_id, symbol) DO UPDATE SET asset_class = excluded.asset_class, contract_size = excluded.contract_size, digits = excluded.digits,
         point = excluded.point, tick_size = excluded.tick_size, tick_value = excluded.tick_value, pip_size = excluded.pip_size,
         base_currency = excluded.base_currency, quote_currency = excluded.quote_currency, profit_currency = excluded.profit_currency, source = 'mt5', updated_at = excluded.updated_at`,
    accountId, s.symbol, s.assetClass, s.contractSize, s.digits, s.point, s.tickSize, s.tickValue, s.pipSize, s.baseCurrency, s.quoteCurrency, s.profitCurrency, now());
}

// ---------- trades ----------

const TRADE_SELECT = `SELECT t.*, s.name AS strategy_name,
  (SELECT COALESCE(json_agg(g.name)::text, '[]') FROM trade_tags tt JOIN tags g ON g.id = tt.tag_id WHERE tt.trade_id = t.id AND g.kind = 'custom') AS tag_names,
  (SELECT COALESCE(json_agg(g.name)::text, '[]') FROM trade_tags tt JOIN tags g ON g.id = tt.tag_id WHERE tt.trade_id = t.id AND g.kind = 'strategy') AS strategy_tag_names
  FROM trades t LEFT JOIN strategies s ON s.id = t.strategy_id`;

function toTrade(r: Row): Trade {
  return {
    id: r.id as number,
    accountId: r.account_id as number,
    symbol: r.symbol as string,
    side: r.side as "long" | "short",
    assetClass: r.asset_class as AssetClass,
    optionRight: (r.option_right as Trade["optionRight"]) ?? null,
    strike: (r.strike as number | null) ?? null,
    expiry: (r.expiry as string | null) ?? null,
    session: r.session as Trade["session"],
    openedAt: r.opened_at as string,
    closedAt: (r.closed_at as string | null) ?? null,
    entryPrice: r.entry_price as number,
    exitPrice: (r.exit_price as number | null) ?? null,
    quantity: r.quantity as number,
    multiplier: r.multiplier as number,
    stopPrice: (r.stop_price as number | null) ?? null,
    targetPrice: (r.target_price as number | null) ?? null,
    commission: r.commission as number,
    swap: r.swap as number,
    otherFees: r.other_fees as number,
    fxRate: r.fx_rate as number | null,
    setup: r.setup as string,
    strategy: (r.strategy_name as string | null) ?? "",
    tags: JSON.parse(r.tag_names as string),
    strategyTags: JSON.parse(r.strategy_tag_names as string),
    emotionBefore: (r.emotion_before as Trade["emotionBefore"]) ?? null,
    emotionAfter: (r.emotion_after as Trade["emotionAfter"]) ?? null,
    followedPlan: r.followed_plan === null ? null : r.followed_plan === 1,
    grade: (r.grade as Trade["grade"]) ?? null,
    planNotes: r.plan_notes as string,
    notes: r.notes as string,
    entryReason: r.entry_reason as string,
    exitReason: r.exit_reason as string,
    lessons: r.lessons as string,
    mistakes: JSON.parse(r.mistakes as string),
    confidence: r.confidence as number | null,
    discipline: r.discipline as number | null,
    fear: r.fear as number | null,
    greed: r.greed as number | null,
    revengeTrade: r.revenge_trade === 1,
    overtrading: r.overtrading === 1,
    impulsiveEntry: r.impulsive_entry === 1,
    earlyExit: r.early_exit === 1,
    ruleViolations: r.rule_violations as string,
    source: r.source as TradeSource,
    importBatch: (r.import_batch as string | null) ?? null,
    brokerPositionId: (r.broker_position_id as string | null) ?? null,
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
    status: r.status as Trade["status"],
    pnlStatus: r.pnl_status as Trade["pnlStatus"],
    remainingQty: r.remaining_qty as number,
    grossPnl: r.gross_pnl as number | null,
    pnl: r.net_pnl as number | null,
    riskAmount: r.risk_amount as number | null,
    rMultiple: r.r_multiple as number | null,
    plannedR: r.planned_r as number | null,
    mae: (r.mae as number | null) ?? null,
    mfe: (r.mfe as number | null) ?? null,
    holdingMinutes: r.holding_minutes as number | null,
  };
}

export interface TradeFilters {
  accountId?: number;
  symbol?: string;
  strategy?: string;
  from?: string;
  to?: string;
  source?: TradeSource;
  outcome?: "win" | "loss" | "breakeven" | "open" | "pending";
  /** Close-time window, for a calendar day. `from` and `to` are open-time. */
  side?: "long" | "short";
  /** In the zone chosen in Settings, of the open time. Sunday is 0. */
  weekday?: number;
  hour?: number;
  /** The trades analytics counts: closed, with a known result. */
  closedOnly?: boolean;
  closedFrom?: string;
  closedTo?: string;
  plan?: "on" | "off" | "unanswered";
  session?: string;
  tag?: string;
  mistake?: string;
  emotion?: string;
  grade?: string;
  assetClass?: string;
  /** From is included, below is not, so bands next to each other never share a trade. */
  rMin?: number;
  rMax?: number;
  holdMin?: number;
  holdMax?: number;
  q?: string;
  currency?: string;
}

async function whereClause(userId: number, f: TradeFilters): Promise<{ sql: string; args: (string | number)[] }> {
  const where = ["t.user_id = ?", "t.deleted_at IS NULL"];
  const args: (string | number)[] = [userId];
  const add = (sql: string, ...values: (string | number)[]) => {
    where.push(sql);
    args.push(...values);
  };
  if (f.accountId) add("t.account_id = ?", f.accountId);
  if (f.symbol) add("t.symbol = ?", f.symbol.toUpperCase());
  if (f.strategy) add("s.name = ?", f.strategy);
  if (f.from) add("t.opened_at >= ?", f.from);
  if (f.to) add("t.opened_at <= ?", f.to);
  if (f.source) add("t.source = ?", f.source);
  // Backtests are practice: they never mix into live figures unless their session or source is asked for.
  else if (!f.accountId) add("t.source != 'backtest'");
  if (f.session) add("t.session = ?", f.session);
  if (f.side) add("t.side = ?", f.side);
  if (f.weekday !== undefined) add("zone_part(t.opened_at, ?, 'weekday') = ?", (await getSettings(userId)).timeZone, f.weekday);
  if (f.hour !== undefined) add("zone_part(t.opened_at, ?, 'hour') = ?", (await getSettings(userId)).timeZone, f.hour);
  if (f.closedOnly) add("t.status = 'closed' AND t.pnl_status = 'ok'");
  if (f.currency) add("t.account_id IN (SELECT id FROM accounts WHERE user_id = ? AND currency = ?)", userId, f.currency);
  if (f.outcome === "win") add("t.status = 'closed' AND t.net_pnl > 0");
  if (f.outcome === "loss") add("t.status = 'closed' AND t.net_pnl < 0");
  if (f.outcome === "breakeven") add("t.status = 'closed' AND t.net_pnl = 0");
  if (f.outcome === "open") add("t.status != 'closed'");
  if (f.outcome === "pending") add("t.pnl_status != 'ok'");
  if (f.closedFrom) add("t.closed_at >= ?", f.closedFrom);
  if (f.closedTo) add("t.closed_at <= ?", f.closedTo);
  if (f.plan === "on") add("t.followed_plan = 1");
  if (f.plan === "off") add("t.followed_plan = 0");
  if (f.plan === "unanswered") add("t.followed_plan IS NULL");
  if (f.tag) add("t.id IN (SELECT tt.trade_id FROM trade_tags tt JOIN tags g ON g.id = tt.tag_id WHERE g.name = ?)", f.tag);
  if (f.mistake) add("EXISTS (SELECT 1 FROM json_array_elements_text(t.mistakes::json) AS e(value) WHERE value = ?)", f.mistake);
  if (f.emotion) add("t.emotion_before = ?", f.emotion);
  if (f.grade) add("t.grade = ?", f.grade);
  if (f.assetClass) add("t.asset_class = ?", f.assetClass);
  if (f.rMin !== undefined) add("t.r_multiple >= ?", f.rMin);
  if (f.rMax !== undefined) add("t.r_multiple < ?", f.rMax);
  if (f.holdMin !== undefined) add("t.holding_minutes >= ?", f.holdMin);
  if (f.holdMax !== undefined) add("t.holding_minutes < ?", f.holdMax);
  if (f.q) {
    const like = `%${f.q.replace(/[\\%_]/g, "\\$&")}%`;
    const idMatch = /^#?(\d+)$/.exec(f.q.trim());
    add(
      `(t.symbol ILIKE ? ESCAPE '\\' OR t.setup ILIKE ? ESCAPE '\\' OR t.notes ILIKE ? ESCAPE '\\' OR t.plan_notes ILIKE ? ESCAPE '\\' OR s.name ILIKE ? ESCAPE '\\'
        OR t.id IN (SELECT tt.trade_id FROM trade_tags tt JOIN tags g ON g.id = tt.tag_id WHERE g.name ILIKE ? ESCAPE '\\')${idMatch ? " OR t.id = ?" : ""})`,
      like, like, like, like, like, like, ...(idMatch ? [Number(idMatch[1])] : []),
    );
  }
  return { sql: where.join(" AND "), args };
}

export type TradeSort = "openedAt" | "closedAt" | "pnl" | "rMultiple" | "symbol" | "quantity" | "hold";
const SORT_COLUMNS: Record<TradeSort, string> = { openedAt: "t.opened_at", closedAt: "t.closed_at", pnl: "t.net_pnl", rMultiple: "t.r_multiple", symbol: "t.symbol", quantity: "t.quantity", hold: "t.holding_minutes" };

export async function listTradesPage(userId: number, f: TradeFilters, sort: TradeSort, dir: "asc" | "desc", page: number, pageSize: number): Promise<{ trades: Trade[]; total: number }> {
  const { sql, args } = await whereClause(userId, f);
  const total = ((await one(`SELECT COUNT(*) AS n FROM trades t LEFT JOIN strategies s ON s.id = t.strategy_id WHERE ${sql}`, ...args)) as { n: number }).n;
  const rows = (await all(`${TRADE_SELECT} WHERE ${sql} ORDER BY ${SORT_COLUMNS[sort]} IS NULL, ${SORT_COLUMNS[sort]} ${dir === "asc" ? "ASC" : "DESC"}, t.id DESC LIMIT ? OFFSET ?`, ...args, pageSize, (page - 1) * pageSize)) as Row[];
  return { trades: rows.map(toTrade), total };
}

/** Everything matching, newest first, for analytics and Jarvis's context. */
export async function listTrades(userId: number, f: TradeFilters = {}): Promise<Trade[]> {
  const { sql, args } = await whereClause(userId, f);
  return ((await all(`${TRADE_SELECT} WHERE ${sql} ORDER BY t.opened_at DESC, t.id DESC`, ...args)) as Row[]).map(toTrade);
}

export async function listFacets(userId: number) {
  const symbols = (await all("SELECT DISTINCT symbol FROM trades WHERE user_id = ? AND deleted_at IS NULL ORDER BY symbol", userId)) as { symbol: string }[];
  const tags = (await all("SELECT DISTINCT name, kind FROM tags WHERE user_id = ? ORDER BY name", userId)) as { name: string; kind: string }[];
  return { symbols: symbols.map((s) => s.symbol), tags, strategies: (await listStrategies(userId)).map((s) => s.name) };
}

function toExecution(r: Row): Execution {
  return {
    id: r.id as number,
    role: r.role as Execution["role"],
    price: r.price as number,
    quantity: r.quantity as number,
    executedAt: r.executed_at as string,
    commission: r.commission as number,
    swap: r.swap as number,
    fee: r.fee as number,
    profit: r.profit as number | null,
    source: r.source as string,
    brokerDealId: r.broker_deal_id as string | null,
    brokerOrderId: r.broker_order_id as string | null,
    brokerPositionId: r.broker_position_id as string | null,
  };
}

export async function listAttachments(tradeId: number): Promise<Attachment[]> {
  const rows = (await all("SELECT id, trade_id, kind, filename, mime, size, created_at FROM attachments WHERE trade_id = ? ORDER BY id", tradeId)) as Row[];
  return rows.map((r) => ({ id: r.id as number, tradeId: r.trade_id as number, kind: r.kind as Attachment["kind"], filename: r.filename as string, mime: r.mime as string, size: r.size as number, createdAt: r.created_at as string }));
}

export async function getTrade(userId: number, id: number): Promise<Trade | null> {
  const r = (await one(`${TRADE_SELECT} WHERE t.id = ? AND t.user_id = ? AND t.deleted_at IS NULL`, id, userId)) as Row | undefined;
  if (!r) return null;
  return {
    ...toTrade(r),
    executions: ((await all("SELECT * FROM executions WHERE trade_id = ? ORDER BY executed_at, id", id)) as Row[]).map(toExecution),
    attachments: await listAttachments(id),
  };
}

const iso = (v: string) => new Date(v).toISOString();

/** Re-derives a trade's stored results from its fills. The only writer of those columns. */
export async function recalculateTrade(tradeId: number) {
  const t = (await one(`SELECT t.*, a.currency AS account_currency, i.profit_currency FROM trades t JOIN accounts a ON a.id = t.account_id
      LEFT JOIN instruments i ON i.account_id = t.account_id AND i.symbol = t.symbol WHERE t.id = ?`, tradeId)) as Row | undefined;
  if (!t) return;
  const fills = (await all("SELECT * FROM executions WHERE trade_id = ? ORDER BY executed_at, id", tradeId)) as Row[];
  const pick = (role: string): Fill[] => fills.filter((f) => f.role === role).map((f) => ({ price: f.price as number, qty: f.quantity as number }));
  const [entries, exits] = [pick("entry"), pick("exit")];
  if (entries.length === 0) return;
  const brokerProfit = t.broker_profit as number | null;
  const r = computePosition({
    side: t.side as "long" | "short",
    symbol: t.symbol as string,
    accountCurrency: t.account_currency as string,
    profitCurrency: t.profit_currency as string | null,
    contractSize: t.multiplier as number,
    fxRate: t.fx_rate as number | null,
    entries,
    exits,
    commission: t.commission as number,
    swap: t.swap as number,
    otherFees: t.other_fees as number,
    stopPrice: t.stop_price as number | null,
    targetPrice: t.target_price as number | null,
    brokerProfit: exits.length ? brokerProfit : null,
  });
  const openedAt = fills.find((f) => f.role === "entry")!.executed_at as string;
  const lastExit = fills.filter((f) => f.role === "exit").at(-1)?.executed_at as string | undefined;
  const closedAt = r.status === "closed" ? (lastExit ?? null) : null;
  await run(`UPDATE trades SET opened_at = ?, closed_at = ?, entry_price = ?, exit_price = ?, quantity = ?, status = ?, pnl_status = ?, remaining_qty = ?,
      gross_pnl = ?, net_pnl = ?, risk_amount = ?, r_multiple = ?, planned_r = ?, holding_minutes = ? WHERE id = ?`, openedAt, closedAt, r.avgEntry, r.avgExit, r.enteredQty, r.status, r.pnlStatus, r.remainingQty, r.grossPnl, r.netPnl, r.initialRisk, r.rMultiple, r.plannedR,
      closedAt ? (Date.parse(closedAt) - Date.parse(openedAt)) / 60000 : null, tradeId);
  // The one place every trade passes after a change, from any source: the auto-tag rules run here.
  await applyRules(tradeId);
}

export async function recalculateAccount(accountId: number) {
  const rows = (await all("SELECT id FROM trades WHERE account_id = ?", accountId)) as { id: number }[];
  for (const { id } of rows) await recalculateTrade(id);
}

async function writeFills(tradeId: number, accountId: number, source: string, t: TradeData) {
  await run("DELETE FROM executions WHERE trade_id = ? AND broker_deal_id IS NULL", tradeId);
  const fills = t.executions?.length
    ? t.executions
    : [
        { role: "entry" as const, price: t.entryPrice, quantity: t.quantity, executedAt: t.openedAt },
        ...(t.exitPrice !== null && t.closedAt ? [{ role: "exit" as const, price: t.exitPrice, quantity: t.quantity, executedAt: t.closedAt }] : []),
      ];
  const insert = "INSERT INTO executions (trade_id, account_id, role, price, quantity, executed_at, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)";
  for (const f of fills) (await run(insert, tradeId, accountId, f.role, f.price, f.quantity, iso(f.executedAt), source, now()));
}

const ANNOTATIONS = ["setup", "emotion_before", "emotion_after", "followed_plan", "grade", "plan_notes", "notes", "entry_reason", "exit_reason", "lessons", "mistakes",
  "confidence", "discipline", "fear", "greed", "revenge_trade", "overtrading", "impulsive_entry", "early_exit", "rule_violations", "strategy_id"];

const bool = (v: boolean | null) => (v === null ? null : v ? 1 : 0);

async function annotationValues(userId: number, t: TradeData) {
  return [t.setup, t.emotionBefore, t.emotionAfter, bool(t.followedPlan), t.grade, t.planNotes, t.notes, t.entryReason, t.exitReason, t.lessons, JSON.stringify(t.mistakes),
    t.confidence, t.discipline, t.fear, t.greed, bool(t.revengeTrade), bool(t.overtrading), bool(t.impulsiveEntry), bool(t.earlyExit), t.ruleViolations, await strategyId(userId, t.strategy)];
}

const MARKET = ["account_id", "symbol", "side", "asset_class", "option_right", "strike", "expiry", "session", "opened_at", "closed_at", "entry_price", "exit_price", "quantity", "multiplier", "stop_price", "target_price", "commission", "swap", "other_fees", "fx_rate"];

function marketValues(t: TradeData) {
  const assetClass = t.assetClass ?? classifySymbol(t.symbol);
  const option = assetClass === "option";
  return [t.accountId, t.symbol, t.side, assetClass, option ? t.optionRight : null, option ? t.strike : null, option ? t.expiry : null, t.session ?? sessionFor(t.openedAt), iso(t.openedAt), t.closedAt ? iso(t.closedAt) : null, t.entryPrice, t.exitPrice, t.quantity, t.multiplier,
    t.stopPrice, t.targetPrice, t.commission, t.swap, t.otherFees, t.fxRate];
}

export interface TradeOrigin {
  source?: TradeSource;
  importBatch?: string | null;
  sourceKey?: string | null;
}

/** No transaction of its own, so an import can wrap many of these in one. */
async function insertTrade(userId: number, t: TradeData, origin: TradeOrigin): Promise<number> {
  const source = origin.source ?? "manual";
  const ts = now();
  const cols = [...MARKET, ...ANNOTATIONS, "user_id", "source", "import_batch", "source_key", "created_at", "updated_at"];
  const res = await insert(`INSERT INTO trades (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`, ...marketValues(t), ...await annotationValues(userId, t), userId, source, origin.importBatch ?? null, origin.sourceKey ?? null, ts, ts);
  const id = res;
  await writeFills(id, t.accountId, source, t);
  await setTags(userId, id, t.tags, "custom");
  await setTags(userId, id, t.strategyTags, "strategy");
  await rememberInstrument(t.accountId, t.symbol, t.assetClass ?? classifySymbol(t.symbol), t.multiplier);
  await recalculateTrade(id);
  return id;
}

export async function createTrade(userId: number, t: TradeData, origin: TradeOrigin = {}): Promise<Trade> {
  const id = await tx(async () => {
    const created = await insertTrade(userId, t, origin);
    await audit(userId, "trade.created", "trade", created, { source: origin.source ?? "manual" });
    return created;
  });
  return await getTrade(userId, id) as Trade;
}

/**
 * Synced trades take annotations only: their prices, sizes and costs belong to the broker,
 * and the next sync must not disagree with an edit. The stop and target stay editable
 * because MT5 often has no record of the original stop, and R depends on it.
 */
export async function updateTrade(userId: number, id: number, t: TradeData): Promise<Trade | null> {
  const existing = (await one("SELECT source FROM trades WHERE id = ? AND user_id = ? AND deleted_at IS NULL", id, userId)) as { source: string } | undefined;
  if (!existing) return null;
  const synced = existing.source === "mt5";
  const cols = synced ? ["stop_price", "target_price", ...ANNOTATIONS] : [...MARKET, ...ANNOTATIONS];
  const values = synced ? [t.stopPrice, t.targetPrice, ...await annotationValues(userId, t)] : [...marketValues(t), ...await annotationValues(userId, t)];
  await tx(async () => {
    await run(`UPDATE trades SET ${cols.map((c) => `${c} = ?`).join(", ")}, updated_at = ? WHERE id = ? AND user_id = ?`, ...values, now(), id, userId);
    // Prices or times may have moved, so what was read from the bars no longer holds.
    if (!synced) (await run("UPDATE trades SET mae = NULL, mfe = NULL, excursion_note = NULL WHERE id = ?", id));
    if (!synced) await writeFills(id, t.accountId, existing.source, t);
    await setTags(userId, id, t.tags, "custom");
    await setTags(userId, id, t.strategyTags, "strategy");
    await recalculateTrade(id);
    await audit(userId, "trade.updated", "trade", id);
  });
  return getTrade(userId, id);
}

/** A manual copy, for logging a similar trade. Broker identifiers and attachments stay with the original. */
export async function duplicateTrade(userId: number, id: number): Promise<Trade | null> {
  const t = await getTrade(userId, id);
  if (!t) return null;
  const { executions, ...rest } = t;
  const data: TradeData = {
    ...rest,
    executions: executions?.map((e) => ({ role: e.role, price: e.price, quantity: e.quantity, executedAt: e.executedAt })) ?? null,
  };
  return createTrade(userId, data, { source: "manual" });
}

export type BulkAction = { type: "setStrategy" | "addTag" | "removeTag"; name: string } | { type: "clearStrategy" } | { type: "moveAccount"; accountId: number };

const MAX_TAGS = 12;

/**
 * One change across trades, all in one transaction. Notes-style fields are fair on any trade, synced ones included.
 * Moving is not: a synced trade belongs to its broker account, and money can't change currency unconverted.
 */
export async function bulkUpdateTrades(userId: number, ids: number[], action: BulkAction): Promise<{ changed: number; skipped: { reason: string; count: number }[] }> {
  const skipped = new Map<string, number>();
  const skip = (reason: string) => skipped.set(reason, (skipped.get(reason) ?? 0) + 1);
  let changed = 0;

  await tx(async () => {
    const target = action.type === "moveAccount" ? await getAccount(userId, action.accountId) : null;
    if (action.type === "moveAccount" && !target) throw new Error("That account doesn't exist.");
    for (const id of ids) {
      const t = (await one("SELECT t.id, t.account_id, t.source, t.source_key, t.symbol, t.asset_class, t.multiplier, a.currency FROM trades t JOIN accounts a ON a.id = t.account_id WHERE t.id = ? AND t.user_id = ? AND t.deleted_at IS NULL", id, userId)) as Row | undefined;
      if (!t) {
        skip("not found");
        continue;
      }
      if (action.type === "setStrategy") {
        await run("UPDATE trades SET strategy_id = ?, updated_at = ? WHERE id = ?", await strategyId(userId, action.name), now(), id);
      } else if (action.type === "clearStrategy") {
        await run("UPDATE trades SET strategy_id = NULL, updated_at = ? WHERE id = ?", now(), id);
      } else if (action.type === "addTag") {
        const { n } = (await one("SELECT COUNT(*) AS n FROM trade_tags tt JOIN tags g ON g.id = tt.tag_id WHERE tt.trade_id = ? AND g.kind = 'custom'", id)) as { n: number };
        if (n >= MAX_TAGS) {
          skip(`already has ${MAX_TAGS} tags`);
          continue;
        }
        await run("INSERT INTO tags (user_id, name, kind) VALUES (?, ?, 'custom') ON CONFLICT DO NOTHING", userId, action.name);
        const tag = (await one("SELECT id FROM tags WHERE user_id = ? AND name = ? AND kind = 'custom'", userId, action.name)) as { id: number };
        await run("INSERT INTO trade_tags (trade_id, tag_id) VALUES (?, ?) ON CONFLICT DO NOTHING", id, tag.id);
      } else if (action.type === "removeTag") {
        await run("DELETE FROM trade_tags WHERE trade_id = ? AND tag_id IN (SELECT id FROM tags WHERE user_id = ? AND name = ? AND kind = 'custom')", id, userId, action.name);
      } else {
        const to = target as Account;
        if (t.account_id === to.id) {
          skip("already in that account");
          continue;
        }
        if (t.source === "mt5") {
          skip("synced from MT5, so it stays in its broker account");
          continue;
        }
        if (t.source === "backtest" || to.source === "backtest") {
          skip("backtest trades stay in their session");
          continue;
        }
        if (t.currency !== to.currency) {
          skip("that account is in another currency");
          continue;
        }
        if (t.source_key && (await one("SELECT 1 FROM trades WHERE account_id = ? AND source = ? AND source_key = ?", to.id, t.source as string, t.source_key as string))) {
          skip("that account already has this imported trade");
          continue;
        }
        await run("UPDATE trades SET account_id = ?, updated_at = ? WHERE id = ?", to.id, now(), id);
        await run("UPDATE executions SET account_id = ? WHERE trade_id = ?", to.id, id);
        await rememberInstrument(to.id, t.symbol as string, t.asset_class as AssetClass, t.multiplier as number);
        await recalculateTrade(id);
      }
      changed++;
    }
    await audit(userId, "trade.bulk_updated", "trade", ids.join(","), { action: action.type, changed });
  });
  return { changed, skipped: [...skipped].map(([reason, count]) => ({ reason, count })) };
}

/** Soft delete so the UI can offer undo; purgeDeleted removes them after 30 days. */
export async function setTradesDeleted(userId: number, ids: number[], deleted: boolean): Promise<number> {
  if (ids.length === 0) return 0;
  const changed = await run(`UPDATE trades SET deleted_at = ? WHERE user_id = ? AND id IN (${ids.map(() => "?").join(",")})`, deleted ? now() : null, userId, ...ids);
  await audit(userId, deleted ? "trade.deleted" : "trade.restored", "trade", ids.join(","));
  await purgeDeleted();
  return changed;
}

// ---------- imports ----------

export async function existingSourceKeys(userId: number, accountId: number): Promise<Set<string>> {
  const rows = (await all("SELECT source_key FROM trades WHERE user_id = ? AND account_id = ? AND source_key IS NOT NULL AND deleted_at IS NULL", userId, accountId)) as { source_key: string }[];
  return new Set(rows.map((r) => r.source_key));
}

export interface ImportRecord {
  filename: string;
  fileSha256: string;
  storedName: string | null;
  format: string;
  adapter: string;
  options: unknown;
  totalRows: number;
  duplicates: number;
  invalid: number;
  errors: unknown[];
}

/** All or nothing: a failure on any row leaves no trades and no batch behind. */
export async function importTrades(userId: number, accountId: number, rows: { trade: TradeData; sourceKey: string }[], record: ImportRecord): Promise<{ batch: string; count: number }> {
  const batch = randomUUID();
  await tx(async () => {
    await run(`INSERT INTO import_batches (id, user_id, account_id, filename, file_sha256, stored_name, format, adapter, options, total_rows, imported, duplicates, invalid, errors, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, batch, userId, accountId, record.filename, record.fileSha256, record.storedName, record.format, record.adapter, JSON.stringify(record.options), record.totalRows, rows.length, record.duplicates, record.invalid, JSON.stringify(record.errors), now());
    for (const r of rows) await insertTrade(userId, r.trade, { source: "csv", importBatch: batch, sourceKey: r.sourceKey });
    await audit(userId, "import.committed", "import_batch", batch, { rows: rows.length, duplicates: record.duplicates, invalid: record.invalid, format: record.format });
  });
  return { batch, count: rows.length };
}

export async function undoImport(userId: number, batch: string): Promise<number> {
  const attachments = ((await all("SELECT a.stored_name FROM attachments a JOIN trades t ON t.id = a.trade_id WHERE t.import_batch = ? AND t.user_id = ?", batch, userId)) as { stored_name: string }[]).map((r) => r.stored_name);
  const upload = (await one("SELECT stored_name FROM import_batches WHERE id = ? AND user_id = ? AND stored_name IS NOT NULL", batch, userId)) as { stored_name: string } | undefined;
  const removed = await tx(async () => {
    const n = Number((await run("DELETE FROM trades WHERE import_batch = ? AND user_id = ?", batch, userId)));
    await run("UPDATE import_batches SET status = 'undone', stored_name = NULL WHERE id = ? AND user_id = ?", batch, userId);
    await audit(userId, "import.undone", "import_batch", batch, { removed: n });
    return n;
  });
  await removeFiles("attachments", attachments);
  if (upload) await removeFiles("imports", [upload.stored_name]);
  return removed;
}

export async function listImports(userId: number) {
  return (await all("SELECT id, account_id, filename, format, adapter, total_rows, imported, duplicates, invalid, status, created_at FROM import_batches WHERE user_id = ? ORDER BY created_at DESC LIMIT 100", userId));
}

// ---------- reconciliation ----------

export interface ReconcilePair {
  a: Trade;
  b: Trade;
  reason: string;
}

/**
 * The same trade seen from two sources: same account, symbol, side and size, entry price
 * within a tick's worth, opened within a minute. Time alone never counts as a match.
 * Only ever suggests; the user decides.
 */
export async function reconciliationCandidates(userId: number): Promise<ReconcilePair[]> {
  const rows = (await all(`SELECT a.id AS a_id, b.id AS b_id FROM trades a JOIN trades b
        ON b.account_id = a.account_id AND b.symbol = a.symbol AND b.side = a.side AND b.id > a.id AND b.source != a.source
       AND ABS(b.quantity - a.quantity) < 0.0000001 AND ABS(b.entry_price - a.entry_price) <= ABS(a.entry_price) * 0.00001
       AND b.opened_at::timestamptz BETWEEN a.opened_at::timestamptz - interval '60 seconds' AND a.opened_at::timestamptz + interval '60 seconds'
       WHERE a.user_id = ? AND a.deleted_at IS NULL AND b.deleted_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM reconciliations r WHERE r.trade_a = a.id AND r.trade_b = b.id)
       LIMIT 100`, userId)) as { a_id: number; b_id: number }[];
  const pairs = await Promise.all(rows.map(async ({ a_id, b_id }) => [await getTrade(userId, a_id), await getTrade(userId, b_id)] as const));
  return pairs.flatMap(([a, b]) => {
    return a && b ? [{ a, b, reason: `Same account, ${a.symbol} ${a.side}, size ${a.quantity}, near-identical entry, opened within a minute.` }] : [];
  });
}

/**
 * Keeps both records, or folds one into the other: the kept trade's numbers stay, and notes,
 * tags and psychology the other holds are copied only where the kept trade is empty.
 */
export async function resolveReconciliation(userId: number, keepId: number, otherId: number, decision: "kept_both" | "merged"): Promise<boolean> {
  const [keep, other] = [await getTrade(userId, keepId), await getTrade(userId, otherId)];
  if (!keep || !other) return false;
  const [a, b] = keepId < otherId ? [keepId, otherId] : [otherId, keepId];
  await tx(async () => {
    await run("INSERT INTO reconciliations (user_id, trade_a, trade_b, decision, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING", userId, a, b, decision, now());
    if (decision === "merged") {
      await run(`UPDATE trades SET
          notes = CASE WHEN notes = '' THEN ? ELSE notes END, plan_notes = CASE WHEN plan_notes = '' THEN ? ELSE plan_notes END,
          setup = CASE WHEN setup = '' THEN ? ELSE setup END, lessons = CASE WHEN lessons = '' THEN ? ELSE lessons END,
          entry_reason = CASE WHEN entry_reason = '' THEN ? ELSE entry_reason END, exit_reason = CASE WHEN exit_reason = '' THEN ? ELSE exit_reason END,
          grade = COALESCE(grade, ?), emotion_before = COALESCE(emotion_before, ?), emotion_after = COALESCE(emotion_after, ?), followed_plan = COALESCE(followed_plan, ?),
          stop_price = COALESCE(stop_price, ?), target_price = COALESCE(target_price, ?)
        WHERE id = ?`, other.notes, other.planNotes, other.setup, other.lessons, other.entryReason, other.exitReason, other.grade, other.emotionBefore, other.emotionAfter, bool(other.followedPlan), other.stopPrice, other.targetPrice, keepId);
      await run("INSERT INTO trade_tags (trade_id, tag_id) SELECT ?, tag_id FROM trade_tags WHERE trade_id = ? ON CONFLICT DO NOTHING", keepId, otherId);
      await run("UPDATE attachments SET trade_id = ? WHERE trade_id = ?", keepId, otherId);
      await run("UPDATE trades SET deleted_at = ? WHERE id = ?", now(), otherId);
      await recalculateTrade(keepId);
    }
    await audit(userId, "reconciliation.resolved", "trade", `${keepId},${otherId}`, { decision });
  });
  return true;
}

// ---------- whole-store operations ----------

export async function exportAll(userId: number) {
  const byUser = async (table: string) => (await all(`SELECT * FROM ${table} WHERE user_id = ?`, userId));
  const byAccount = async (table: string) => (await all(`SELECT x.* FROM ${table} x JOIN accounts a ON a.id = x.account_id WHERE a.user_id = ?`, userId));
  return {
    exportedAt: now(),
    format: "jarvis-export-v2",
    accounts: await byUser("accounts"),
    // Includes trades awaiting purge (deleted_at set): the export claims to hold everything stored.
    trades: await byUser("trades"),
    executions: await byAccount("executions"),
    orders: await byAccount("orders"),
    instruments: await byAccount("instruments"),
    strategies: await byUser("strategies"),
    tags: await byUser("tags"),
    importBatches: await byUser("import_batches"),
    attachments: (await all("SELECT id, trade_id, kind, filename, mime, size, sha256, created_at FROM attachments WHERE user_id = ?", userId)),
    // Only this user's settings row. MT5 connections are left out on purpose: they hold credentials.
    settings: (await all("SELECT * FROM settings WHERE key = ?", `app:${userId}`)),
    jarvisMemories: await byUser("jarvis_memories"),
    jarvisConversations: await byUser("jarvis_conversations"),
    jarvisMessages: (await all("SELECT m.* FROM jarvis_messages m JOIN jarvis_conversations c ON c.id = m.conversation_id WHERE c.user_id = ?", userId)),
    activityLog: await byUser("activity_log"),
    priceBars: await byUser("user_price_bars"),
    marketScores: await byUser("market_scores"),
    dailyJournal: await byUser("daily_journal"),
    missedTrades: await byUser("missed_trades"),
    notes: await byUser("notes"),
    noteFolders: await byUser("note_folders"),
    noteTemplates: await byUser("note_templates"),
    noteVersions: (await all("SELECT v.* FROM note_versions v JOIN notes n ON n.id = v.note_id WHERE n.user_id = ?", userId)),
    noteLinks: (await all("SELECT l.* FROM note_links l JOIN notes n ON n.id = l.note_id WHERE n.user_id = ?", userId)),
    strategyRules: (await all("SELECT r.* FROM strategy_rules r JOIN strategies s ON s.id = r.strategy_id WHERE s.user_id = ?", userId)),
    tradeRuleChecks: (await all("SELECT c.* FROM trade_rule_checks c JOIN trades t ON t.id = c.trade_id WHERE t.user_id = ?", userId)),
    backtestSessions: await byUser("backtest_sessions"),
    challenges: await byUser("challenges"),
    propExpenses: await byUser("prop_expenses"),
    routineItems: await byUser("routine_items"),
    routineChecks: await byUser("routine_checks"),
    goals: await byUser("goals"),
    economicEvents: await byUser("economic_events"),
    tagRules: await byUser("tag_rules"),
    tagRuleHits: (await all("SELECT h.* FROM tag_rule_hits h JOIN tag_rules r ON r.id = h.rule_id WHERE r.user_id = ?", userId)),
    aiReviews: await byUser("ai_reviews"),
    aiUsage: await byUser("ai_usage"),
  };
}

/** Trades and notes deleted more than 30 days ago go for good, with their attachments. */
export async function purgeDeleted() {
  const cutoff = new Date(Date.now() - 30 * 86_400_000).toISOString();
  await run("DELETE FROM notes WHERE deleted_at < ?", cutoff);
  const files = (await all<{ stored_name: string }>("SELECT stored_name FROM attachments WHERE trade_id IN (SELECT id FROM trades WHERE deleted_at < ?)", cutoff)).map((r) => r.stored_name);
  await run("DELETE FROM trades WHERE deleted_at < ?", cutoff);
  await removeFiles("attachments", files);
}

/** Removes this user's data; the login stays. Connected MT5 passwords go with their accounts. */
export async function deleteAllData(userId: number) {
  const storedNames = async (table: string) => (await all<{ stored_name: string }>(`SELECT stored_name FROM ${table} WHERE user_id = ? AND stored_name IS NOT NULL`, userId)).map((r) => r.stored_name);
  const [attachments, uploads] = [await storedNames("attachments"), await storedNames("import_batches")];
  const accountSettings = ((await all("SELECT id FROM accounts WHERE user_id = ?", userId)) as { id: number }[]).map((a) => `mt5:${a.id}`);
  await tx(async () => {
    for (const key of accountSettings) (await run("DELETE FROM settings WHERE key = ?", key));
    for (const table of ["rag_chunks", "ai_cache", "ai_reviews", "tag_rules", "economic_events", "goals", "routine_checks", "routine_items", "prop_expenses", "challenges", "notes", "note_folders", "note_templates", "missed_trades", "daily_journal", "jarvis_conversations", "jarvis_memories", "activity_log", "import_batches", "attachments", "reconciliations", "trades", "tags", "strategies", "accounts", "user_price_bars", "market_scores"])
      (await run(`DELETE FROM ${table} WHERE user_id = ?`, userId));
    await run("DELETE FROM settings WHERE key = ?", `app:${userId}`);
    await audit(userId, "data.deleted_all");
  });
  await removeFiles("attachments", attachments);
  await removeFiles("imports", uploads);
}

