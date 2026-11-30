/** One candle. Time is epoch seconds, UTC. */
export interface Bar {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

export const TIMEFRAME_SECONDS = { M1: 60, M5: 300, M15: 900, H1: 3600, D1: 86400 } as const;
export type Timeframe = keyof typeof TIMEFRAME_SECONDS;

/** Where bars came from: the market-data provider's name. The page always says. */
export type BarSource = string;

export interface BarMarker {
  t: number;
  role: "entry" | "exit";
  side: "long" | "short";
  price: number;
  quantity: number;
  tradeId: number;
}

