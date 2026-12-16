import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { MIGRATIONS } from "./migrations/pg/index";

/**
 * Postgres. Production connects with DATABASE_URL (any managed Postgres). Without it, development and tests run
 * PGlite, an in-process Postgres, in APP_PGLITE_DIR (a folder, or "memory://"), by default ~/.trading-journal-dev/pglite:
 * outside the project, because the dev server reloads the page whenever a file inside it changes. Production refuses
 * PGlite unless the folder is set on purpose.
 *
 * Queries take `?` placeholders. Inside tx(), every query in the callback uses the transaction without being told.
 */

type Row = Record<string, unknown>;
type Param = string | number | bigint | boolean | null | Uint8Array | Buffer;
interface Client {
  query(sql: string, params?: Param[]): Promise<{ rows: Row[]; rowCount?: number | null; affectedRows?: number }>;
}
interface Driver {
  client: Client;
  /** Runs fn with one connection inside BEGIN/COMMIT, rolled back if it throws. */
  transaction<T>(fn: (c: Client) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

const BIGINT = 20;
const NUMERIC = 1700;

async function postgres(url: string): Promise<Driver> {
  const pg = (await import("pg")).default;
  // COUNT and SUM come back as bigint/numeric; every figure here fits a JS number.
  pg.types.setTypeParser(BIGINT, Number);
  pg.types.setTypeParser(NUMERIC, Number);
  const pool = new pg.Pool({ connectionString: url, max: Number(process.env.DATABASE_POOL_MAX) || 10 });
  return {
    client: pool,
    async transaction(fn) {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        const out = await fn(c);
        await c.query("COMMIT");
        return out;
      } catch (err) {
        await c.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        c.release();
      }
    },
    exec: async (sql) => void (await pool.query(sql)),
    close: () => pool.end(),
  };
}

async function pglite(dir: string): Promise<Driver> {
  const { PGlite } = await import("@electric-sql/pglite");
  const { vector } = await import("@electric-sql/pglite-pgvector");
  if (!dir.startsWith("memory://")) mkdirSync(dir, { recursive: true });
  const db = await PGlite.create(dir, { parsers: { [BIGINT]: Number, [NUMERIC]: Number }, extensions: { vector } });
  return {
    client: db,
    transaction: (fn) => db.transaction((tx) => fn(tx)),
    exec: async (sql) => void (await db.exec(sql)),
    close: () => db.close(),
  };
}

function connect(): Promise<Driver> {
  if (process.env.DATABASE_URL) return postgres(process.env.DATABASE_URL);
  const dir = process.env.APP_PGLITE_DIR;
  if (!dir && process.env.NODE_ENV === "production") throw new Error("DATABASE_URL is not set. Production needs a Postgres database.");
  return pglite(dir || path.join(/*turbopackIgnore: true*/ homedir(), ".trading-journal-dev", "pglite"));
}

const g = globalThis as unknown as { __appDb?: Promise<Driver> };
const txClient = new AsyncLocalStorage<Client>();

async function driver(): Promise<Driver> {
  g.__appDb ??= (async () => {
    const d = await connect();
    await migrate(d);
    return d;
  })().catch((err) => {
    g.__appDb = undefined; // the next request tries again
    throw err;
  });
  return g.__appDb;
}

/** `?` to `$1, $2…`, leaving question marks inside quoted strings alone. */
export function numbered(sql: string): string {
  let n = 0;
  let quoted = false;
  let out = "";
  for (const ch of sql) {
    if (ch === "'") quoted = !quoted;
    out += ch === "?" && !quoted ? `$${++n}` : ch;
  }
  return out;
}

async function query(sql: string, params: Param[]) {
  const c = txClient.getStore() ?? (await driver()).client;
  return c.query(numbered(sql), params);
}

export async function all<T = Row>(sql: string, ...params: Param[]): Promise<T[]> {
  return (await query(sql, params)).rows as T[];
}

export async function one<T = Row>(sql: string, ...params: Param[]): Promise<T | undefined> {
  return (await query(sql, params)).rows[0] as T | undefined;
}

/** Rows changed. */
export async function run(sql: string, ...params: Param[]): Promise<number> {
  const r = await query(sql, params);
  return r.rowCount ?? r.affectedRows ?? 0;
}

/** Inserts one row and returns its id. */
export async function insert(sql: string, ...params: Param[]): Promise<number> {
  const r = await query(`${sql} RETURNING id`, params);
  return r.rows[0].id as number;
}

/** All or nothing. A tx inside a tx joins the outer one. */
export async function tx<T>(fn: () => Promise<T>): Promise<T> {
  if (txClient.getStore()) return fn();
  return (await driver()).transaction((c) => txClient.run(c, fn));
}

/** Closes the connection (tests, scripts). */
export async function closeDb(): Promise<void> {
  const d = g.__appDb;
  g.__appDb = undefined;
  if (d) await (await d).close();
}

const MIGRATION_LOCK = 72_635_401;

async function migrate(d: Driver) {
  // One server at a time: a second one waits, then finds nothing left to do.
  await d.transaction(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock($1)", [MIGRATION_LOCK]);
    await c.query("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
    const applied = new Set((await c.query("SELECT version FROM schema_migrations")).rows.map((r) => r.version as number));
    for (const m of MIGRATIONS.filter((x) => !applied.has(x.version))) {
      for (const statement of statements(m.sql)) await c.query(statement);
      await c.query("INSERT INTO schema_migrations (version, name, applied_at) VALUES ($1, $2, $3)", [m.version, m.name, now()]);
    }
  });
  // d.client, not run(): run() waits for the very startup this function is part of.
  await d.client.query("DELETE FROM sessions WHERE expires_at < $1", [now()]);
}

/** A migration's statements, split on semicolons outside quotes and $$ bodies, so each runs inside the transaction. */
function statements(sql: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  let dollar = false;
  const lines = sql.split("\n").filter((l) => !l.trim().startsWith("--"));
  const text = lines.join("\n");
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (!quoted && text.startsWith("$$", i)) {
      dollar = !dollar;
      cur += "$$";
      i++;
      continue;
    }
    if (!dollar && ch === "'") quoted = !quoted;
    if (ch === ";" && !quoted && !dollar) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

export const now = () => new Date().toISOString();

export const getSetting = async (key: string) => (await one<{ value: string }>("SELECT value FROM settings WHERE key = ?", key))?.value ?? null;
export async function putSetting(key: string, value: string) {
  await run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", key, value);
}
export async function deleteSetting(key: string) {
  await run("DELETE FROM settings WHERE key = ?", key);
}

/**
 * True for exactly one caller, across every server, per `everyMs`: "run this at most so often", for a refresh that
 * many requests on many servers may want at once. Forget it with deleteSetting(`claim:${name}`).
 */
export async function claim(name: string, everyMs: number): Promise<boolean> {
  const t = Date.now();
  return (await run(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE settings.value::bigint <= ?",
    `claim:${name}`, String(t), t - everyMs,
  )) > 0;
}

/** A local folder, for the MT5 terminal only. Never holds user data in production. */
export function dataPath(folder: string): string {
  const dir = path.join(/*turbopackIgnore: true*/ process.cwd(), "data", folder);
  mkdirSync(dir, { recursive: true });
  return dir;
}
