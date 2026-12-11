import { marketSymbol, normalizeSymbol } from "./engine/instruments";

/**
 * The markets the Market page scores, by the plain names it uses. A broker's own daily bars for these arrive through
 * the MetaTrader connector and are kept for that user only.
 */
export const CONTEXT_PAIRS = ["XAUUSD", "XAGUSD", "EURUSD", "GBPUSD", "USDJPY", "USDCHF", "USDCAD", "AUDUSD", "NZDUSD", "EURGBP", "EURJPY", "GBPJPY", "AUDJPY"];
export const CONTEXT_OTHER = ["WTI", "US500", "US100", "US30", "BTC"];
export const CONTEXT_MARKETS = [...CONTEXT_PAIRS, ...CONTEXT_OTHER];

// Broker names for the non-currency markets, after suffixes are stripped. shortcut: common names only; add more as brokers show up.
const OTHER: Record<string, string> = {
  US500: "US500", SPX500: "US500", SP500: "US500", SPX: "US500", USA500: "US500",
  US100: "US100", NAS100: "US100", USTEC: "US100", NDX: "US100", USA100: "US100",
  US30: "US30", DJ30: "US30", WS30: "US30", DJI: "US30", USA30: "US30",
  WTI: "WTI", USOIL: "WTI", XTIUSD: "WTI", CRUDE: "WTI", OIL: "WTI",
  BTCUSD: "BTC", BTCUSDT: "BTC", BITCOIN: "BTC",
};

const WANTED = new Set(CONTEXT_MARKETS);

/** The Market-page market a broker's symbol is ("XAUUSD.m" → "XAUUSD", "NAS100" → "US100"), or null if it isn't one. */
export function contextMarket(brokerSymbol: string): string | null {
  const s = normalizeSymbol(brokerSymbol);
  if (OTHER[s]) return OTHER[s];
  const m = marketSymbol(brokerSymbol);
  return m && WANTED.has(m) ? m : null;
}
