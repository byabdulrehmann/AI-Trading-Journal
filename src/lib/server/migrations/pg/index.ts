import baseline from "./001_baseline";
import accounts from "./002_accounts";
import marketData from "./003_market_data";
import mt5Connector from "./004_mt5_connector";
import foreignKeyIndexes from "./005_foreign_key_indexes";
import marketContext from "./006_market_context";
import suspendedUsers from "./007_suspended_users";
import aiUsage from "./008_ai_usage";
import errorGroups from "./009_error_groups";
import aiPipeline from "./010_ai_pipeline";
import adminTwoStep from "./011_admin_two_step";

/** Applied in order, each once, recorded in schema_migrations. */
export const MIGRATIONS: { version: number; name: string; sql: string }[] = [
  { version: 1, name: "baseline", sql: baseline },
  { version: 2, name: "accounts", sql: accounts },
  { version: 3, name: "market data", sql: marketData },
  { version: 4, name: "mt5 connector", sql: mt5Connector },
  { version: 5, name: "foreign key indexes", sql: foreignKeyIndexes },
  { version: 6, name: "market context", sql: marketContext },
  { version: 7, name: "suspended users", sql: suspendedUsers },
  { version: 8, name: "ai usage", sql: aiUsage },
  { version: 9, name: "error groups", sql: errorGroups },
  { version: 10, name: "ai pipeline", sql: aiPipeline },
  { version: 11, name: "admin two step", sql: adminTwoStep },
];
