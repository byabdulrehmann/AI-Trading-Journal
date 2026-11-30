import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";

/** A small old-style SQLite journal, copied into Postgres (PGlite, in memory). Never touches data/. */
const dir = mkdtempSync(path.join(tmpdir(), "jarvis-move-"));
process.env.APP_PGLITE_DIR = "memory://";
process.env.APP_STORAGE_DIR = path.join(dir, "storage");

const { all, closeDb, one, insert } = await import("./db");
const { moveToPostgres } = await import("../../../scripts/move-to-postgres");

after(async () => {
  await closeDb();
  rmSync(dir, { recursive: true, force: true });
});

function oldJournal(file: string) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT, name TEXT, password_hash TEXT, is_owner INTEGER, created_at TEXT);
    CREATE TABLE accounts (id INTEGER PRIMARY KEY, user_id INTEGER, name TEXT, broker TEXT, currency TEXT, starting_balance REAL, archived INTEGER, is_sample INTEGER, source TEXT, created_at TEXT);
    CREATE TABLE trades (id INTEGER PRIMARY KEY, account_id INTEGER, user_id INTEGER, symbol TEXT, side TEXT, opened_at TEXT, entry_price REAL, quantity REAL, source TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE executions (id INTEGER PRIMARY KEY, trade_id INTEGER, account_id INTEGER, role TEXT, price REAL, quantity REAL, executed_at TEXT, created_at TEXT);
    CREATE TABLE attachments (id INTEGER PRIMARY KEY, trade_id INTEGER, user_id INTEGER, kind TEXT, filename TEXT, mime TEXT, size INTEGER, stored_name TEXT, sha256 TEXT, created_at TEXT);
    CREATE TABLE backtest_sessions (id INTEGER PRIMARY KEY, account_id INTEGER, is_sample INTEGER);
    CREATE TABLE sessions (token_hash TEXT, user_id INTEGER, created_at TEXT, expires_at TEXT);
  `);
  const at = "2026-01-02T09:00:00.000Z";
  db.prepare("INSERT INTO users VALUES (1, 'me@example.test', 'Me', 'hash', 1, ?)").run(at);
  db.prepare("INSERT INTO accounts VALUES (1, 1, 'Real', '', 'USD', 1000, 0, 0, 'manual', ?), (2, 1, 'Sample', '', 'USD', 0, 0, 1, 'manual', ?)").run(at, at);
  const t = db.prepare("INSERT INTO trades VALUES (?, ?, 1, 'EURUSD', 'long', ?, 1.1, 1000, ?, ?, ?)");
  t.run(10, 1, at, "manual", at, at);
  t.run(11, 2, at, "sample", at, at);
  db.prepare("INSERT INTO executions VALUES (1, 10, 1, 'entry', 1.1, 1000, ?, ?), (2, 11, 2, 'entry', 1.1, 1000, ?, ?), (3, 99, 1, 'entry', 1, 1, ?, ?)").run(at, at, at, at, at, at);
  db.prepare("INSERT INTO attachments VALUES (1, 10, 1, 'chart', 'a.png', 'image/png', 3, 'kept.png', 'x', ?)").run(at);
  db.prepare("INSERT INTO sessions VALUES ('t', 1, ?, ?)").run(at, "2099-01-01T00:00:00.000Z");
  db.close();
}

test("real rows and their files arrive; sample rows, orphans and sessions stay behind; the SQLite file is untouched", async () => {
  const file = path.join(dir, "old", "kestrel.db");
  mkdirSync(path.join(dir, "old", "attachments"), { recursive: true });
  oldJournal(file);
  writeFileSync(path.join(dir, "old", "attachments", "kept.png"), "png");
  const before = { bytes: readFileSync(file), mtime: statSync(file).mtimeMs };

  const lines: string[] = [];
  await moveToPostgres(file, (l) => lines.push(l));

  assert.deepEqual((await all<{ id: number }>("SELECT id FROM accounts ORDER BY id")).map((r) => r.id), [1]);
  assert.deepEqual((await all<{ id: number }>("SELECT id FROM trades")).map((r) => r.id), [10]);
  assert.deepEqual((await all<{ id: number }>("SELECT id FROM executions")).map((r) => r.id), [1], "the sample trade's fill and the orphan stay behind");
  assert.equal((await one<{ n: number }>("SELECT COUNT(*) AS n FROM sessions"))!.n, 0);
  assert.deepEqual(readdirSync(path.join(dir, "storage", "attachments")), ["kept.png"]);
  // New rows continue after the highest copied id (account 2 was sample data and stayed behind).
  assert.equal(await insert("INSERT INTO accounts (user_id, name, created_at) VALUES (1, 'New', 'x')"), 2);
  assert.ok(lines.includes("trades: 1 copied"), lines.join("\n"));
  assert.ok(lines.includes("executions: 1 copied, 2 left behind"), lines.join("\n"));
  assert.deepEqual(readFileSync(file), before.bytes);
  assert.equal(statSync(file).mtimeMs, before.mtime);

  await assert.rejects(moveToPostgres(file, () => {}), /already has users/);
});
