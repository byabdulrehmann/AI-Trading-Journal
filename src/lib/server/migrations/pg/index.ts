import baseline from "./001_baseline";
import accounts from "./002_accounts";
import marketData from "./003_market_data";
import mt5Connector from "./004_mt5_connector";

/** Applied in order, each once, recorded in schema_migrations. */
export const MIGRATIONS: { version: number; name: string; sql: string }[] = [
  { version: 1, name: "baseline", sql: baseline },
  { version: 2, name: "accounts", sql: accounts },
  { version: 3, name: "market data", sql: marketData },
  { version: 4, name: "mt5 connector", sql: mt5Connector },
];
