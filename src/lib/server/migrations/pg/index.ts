import baseline from "./001_baseline";
import accounts from "./002_accounts";
import marketData from "./003_market_data";
import mt5Connector from "./004_mt5_connector";
import foreignKeyIndexes from "./005_foreign_key_indexes";
import marketContext from "./006_market_context";

/** Applied in order, each once, recorded in schema_migrations. */
export const MIGRATIONS: { version: number; name: string; sql: string }[] = [
  { version: 1, name: "baseline", sql: baseline },
  { version: 2, name: "accounts", sql: accounts },
  { version: 3, name: "market data", sql: marketData },
  { version: 4, name: "mt5 connector", sql: mt5Connector },
  { version: 5, name: "foreign key indexes", sql: foreignKeyIndexes },
  { version: 6, name: "market context", sql: marketContext },
];
