// Copies an existing SQLite journal into Postgres, once. Run by hand:
//
//   DATABASE_URL=postgres://... node --import ./scripts/ts-resolve.mjs scripts/move-to-postgres.ts --from path/to/kestrel.db
//
// Without DATABASE_URL it writes to the development database (PGlite in ~/.trading-journal-dev/pglite, or APP_PGLITE_DIR).
// The SQLite file is opened read-only and never changed. The target must have no users yet.
// Sample data, sessions, rate limits and the AI search index are not copied: the index rebuilds itself, and people
// sign in again. Attachment and import files beside the SQLite file go to storage (S3_BUCKET, or ~/.trading-journal-dev/storage).
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { all, closeDb, one, run, tx } from "../src/lib/server/db";
import { putFile } from "../src/lib/server/storage";

type Row = Record<string, unknown>;

/** Parents before children, so every foreign key finds its row. */
const ORDER = [
  "users", "settings", "accounts", "strategies", "strategy_rules", "import_batches", "trades", "executions", "tags", "trade_tags",
  "trade_rule_checks", "attachments", "reconciliations", "instruments", "mt5_connections", "open_positions", "orders", "sync_jobs",
  "backtest_sessions", "daily_journal", "missed_trades", "note_folders", "notes", "note_links",
  "note_templates", "note_versions", "jarvis_conversations", "jarvis_messages", "jarvis_memories", "ai_keys", "ai_reviews",
  "activity_log", "audit_events", "economic_events", "tag_rules", "tag_rule_hits", "challenges", "prop_expenses", "routine_items",
  "routine_checks", "goals", "early_access", "cot_reports", "fred_observations",
];

/** The old sample data stays behind, by the rules of the last SQLite migration: what real records came to use stays. */
const KEEP: Record<string, string> = {
  accounts: "(is_sample = 0 OR id IN (SELECT account_id FROM trades WHERE source != 'sample'))",
  trades: "(source != 'sample' AND account_id NOT IN (SELECT account_id FROM backtest_sessions WHERE is_sample = 1))",
  backtest_sessions: "is_sample = 0",
  daily_journal: "is_sample = 0",
  missed_trades: "is_sample = 0",
  notes: "is_sample = 0",
  note_folders: "(is_sample = 0 OR id IN (SELECT folder_id FROM notes WHERE is_sample = 0 AND folder_id IS NOT NULL))",
  strategies: "(is_sample = 0 OR id IN (SELECT strategy_id FROM trades WHERE source != 'sample' AND strategy_id IS NOT NULL))",
  // Copies of Forex Factory's feed: not licensed for a commercial product.
  economic_events: "source != 'forexfactory'",
};
/** The column a KEEP rule needs; an old file without it has nothing to leave behind. */
const KEEP_NEEDS: Record<string, string> = { trades: "source", economic_events: "source" };

function arg(name: string): string | null {
  const i = process.argv.indexOf(name);
  return i > 0 ? (process.argv[i + 1] ?? null) : null;
}

export async function moveToPostgres(from: string, log: (line: string) => void = console.log) {
  if (!existsSync(from)) throw new Error(`No SQLite file at ${from}.`);
  const old = new DatabaseSync(from, { readOnly: true });
  try {
    if ((await one<{ n: number }>("SELECT COUNT(*) AS n FROM users"))!.n > 0) throw new Error("The target database already has users. Point DATABASE_URL at an empty one.");
    const oldTables = new Set((old.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name));
    const oldColumns = (table: string) => new Set((old.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
    const copied = new Map<string, Set<unknown>>();
    const files: { area: "attachments" | "imports"; name: string }[] = [];

    await tx(async () => {
      for (const table of ORDER) {
        if (!oldTables.has(table)) continue;
        const cols = (await all<{ column_name: string; is_generated: string }>("SELECT column_name, is_generated FROM information_schema.columns WHERE table_name = ? AND table_schema = current_schema()", table))
          .filter((c) => c.is_generated === "NEVER").map((c) => c.column_name);
        const have = oldColumns(table);
        const shared = cols.filter((c) => have.has(c));
        const keep = KEEP[table] && have.has(KEEP_NEEDS[table] ?? "is_sample") ? ` WHERE ${KEEP[table]}` : "";
        const rows = old.prepare(`SELECT ${shared.map((c) => `"${c}"`).join(", ")} FROM ${table}${keep}`).all() as Row[];
        // Children of a row left behind (sample data, or an orphan) stay behind too.
        const fks = await all<{ col: string; parent: string }>(
          `SELECT kcu.column_name AS col, ccu.table_name AS parent FROM information_schema.table_constraints tc
           JOIN information_schema.key_column_usage kcu ON kcu.constraint_name = tc.constraint_name
           JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name
           WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_name = ?`, table);
        let skipped = 0;
        const ids = new Set<unknown>();
        for (const r of rows) {
          if (fks.some((fk) => r[fk.col] !== null && r[fk.col] !== undefined && copied.has(fk.parent) && !copied.get(fk.parent)!.has(r[fk.col]))) {
            skipped++;
            continue;
          }
          const values = shared.map((c) => (r[c] === undefined ? null : (r[c] as string | number | null | Uint8Array)));
          await run(`INSERT INTO ${table} (${shared.map((c) => `"${c}"`).join(", ")}) VALUES (${shared.map(() => "?").join(", ")})`, ...values);
          if ("id" in r) ids.add(r.id);
          if (table === "attachments") files.push({ area: "attachments", name: r.stored_name as string });
          if (table === "import_batches" && r.stored_name) files.push({ area: "imports", name: r.stored_name as string });
        }
        copied.set(table, ids);
        if (cols.includes("id") && ids.size) await run(`SELECT setval(pg_get_serial_sequence('${table}', 'id'), (SELECT MAX(id) FROM ${table}))`);
        log(`${table}: ${rows.length - skipped} copied${skipped ? `, ${skipped} left behind` : ""}`);
      }
    });

    const dir = path.dirname(from);
    let moved = 0;
    for (const f of files) {
      const file = path.join(dir, f.area, f.name);
      if (!existsSync(file)) continue;
      await putFile(f.area, f.name, readFileSync(file));
      moved++;
    }
    log(`files: ${moved} of ${files.length} copied to storage`);
  } finally {
    old.close();
  }
}

if (process.argv[1]?.endsWith("move-to-postgres.ts")) {
  const from = arg("--from");
  if (!from) {
    console.error("Usage: node --import ./scripts/ts-resolve.mjs scripts/move-to-postgres.ts --from path/to/kestrel.db");
    process.exit(2);
  }
  moveToPostgres(path.resolve(from))
    .then(() => console.log("Done. The SQLite file was not changed."))
    .catch((err) => {
      console.error(err instanceof Error ? err.message : err);
      process.exitCode = 1;
    })
    .finally(() => closeDb());
}
