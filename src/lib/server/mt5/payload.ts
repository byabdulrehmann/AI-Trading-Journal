import { z } from "zod";

/**
 * What the MT5 connector (connectors JournalSync.mq5, an Expert Advisor in the user's own terminal) sends: the account,
 * what's open, and a batch of history. Times are the broker's server time in seconds, as MT5 gives them; quote_time
 * and utc_now let the server measure the broker's offset from UTC. Every field is checked: this comes from outside.
 */
const n = z.number().finite();
const id = z.number().int().nonnegative();
const text = (max: number) => z.string().max(max);

const Deal = z.object({
  ticket: id, order: id, time: id, time_msc: id, type: z.number().int(), entry: z.number().int(), position_id: id,
  volume: n, price: n, commission: n, swap: n, profit: n, fee: n, symbol: text(32), sl: n.optional(), tp: n.optional(),
});

const Order = z.object({
  ticket: id, position_id: id, sl: n, tp: n, symbol: text(32), type: z.number().int(), state: z.number().int(),
  volume_initial: n, volume_current: n, price_open: n, time_setup: id, time_done: id,
});

const Position = z.object({
  identifier: id, symbol: text(32), type: z.number().int(), volume: n, price_open: n, price_current: n,
  sl: n, tp: n, swap: n, profit: n, time: id, time_msc: id,
});

const Spec = z.object({
  name: text(32), trade_contract_size: n, digits: z.number().int(), point: n, trade_tick_size: n, trade_tick_value: n,
  currency_base: text(8), currency_profit: text(8),
});

export const SessionPayload = z.object({
  account: z.object({
    login: z.number().int().positive(), currency: text(8), company: text(120), balance: n, equity: n, margin: n,
    margin_free: n, margin_level: n, profit: n, leverage: z.number().int(), margin_mode: z.number().int(), trade_allowed: z.boolean(),
  }),
  positions: z.array(Position).max(1000),
  orders: z.array(Order).max(1000),
  deals: z.array(Deal).max(2000),
  history_orders: z.array(Order).max(4000),
  symbols: z.record(text(32), Spec).refine((s) => Object.keys(s).length <= 300, "Too many symbols"),
  quote_time: id.nullable(),
  utc_now: id,
  /** Daily bars for the Market page: [time, open, high, low, close], broker time. Optional: older connectors don't send them. */
  bars: z.array(z.object({ symbol: text(32), rates: z.array(z.tuple([id, n, n, n, n])).max(4000) })).max(4).optional(),
});
export type SessionPayload = z.output<typeof SessionPayload>;

/** One request from the connector. */
export const IngestBody = z.object({ server: text(120).min(1), payload: SessionPayload });
