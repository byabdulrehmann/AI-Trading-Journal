// Copies the development database (PGlite) into a real Postgres, once. Run by hand, with the dev server stopped:
//
//   DATABASE_URL=postgres://... node --import ./scripts/ts-resolve.mjs scripts/pglite-to-postgres.ts [--from dir]
//
// --from defaults to APP_PGLITE_DIR or ~/.trading-journal-dev/pglite. The folder is copied to a temporary folder first and
// only the copy is opened, so the original is never changed. The target gets the app's migrations and must have no users yet.
// Every table is copied as it is, sessions included, so nobody has to sign in again. Row counts are checked at the end.
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { closeDb, one } from "../src/lib/server/db";

type Row = Record<string, unknown>;
const BATCH_PARAMS = 30000; // Postgres allows 65535 parameters per statement

function arg(name: string): string | null {
  const i = process.argv.indexOf(name);
  return i > 0 ? (process.argv[i + 1] ?? null) : null;
}

export async function pgliteToPostgres(from: string, url: string, log: (line: string) => void = console.log) {
  const copy = mkdtempSync(path.join(tmpdir(), "pglite-copy-"));
  cpSync(from, copy, { recursive: true });
  const src = await PGlite.create(copy, { extensions: { vector } });
  // The app's own startup on the target: runs every migration.
  await one("SELECT 1");
  await closeDb();
  const dst = new pg.Client({ connectionString: url });
  await dst.connect();
  try {
    const versions = async (q: (s: string) => Promise<{ rows: Row[] }>) => (await q("SELECT version FROM schema_migrations ORDER BY version")).rows.map((r) => Number(r.version)).join(",");
    const [a, b] = [await versions((s) => src.query(s)), await versions((s) => dst.query(s))];
    if (a !== b) throw new Error(`Migrations differ: dev database has ${a}, target has ${b}. Start the dev server once on the old database, then retry.`);
    if (Number((await dst.query("SELECT COUNT(*) AS n FROM users")).rows[0].n) > 0) throw new Error("The target already has users. Point DATABASE_URL at an empty database.");

    const tables = (await src.query<{ t: string }>("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' AND table_name <> 'schema_migrations' ORDER BY 1")).rows.map((r) => r.t);
    await dst.query("BEGIN");
    // Rows go in table by table, not parents first; foreign keys are checked by the counts and the app, not mid-copy.
    await dst.query("SET LOCAL session_replication_role = replica");
    for (const t of tables) {
      const cols = (await src.query<{ c: string }>("SELECT column_name AS c FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND is_generated = 'NEVER' ORDER BY ordinal_position", [t])).rows.map((r) => r.c);
      const list = cols.map((c) => `"${c}"`).join(", ");
      // Vectors as text: both sides read pgvector's text form.
      const select = cols.map((c) => `"${c}"${c === "embedding" ? "::text" : ""}`).join(", ");
      const rows = (await src.query<Row>(`SELECT ${select} FROM "${t}"`)).rows;
      const per = Math.max(1, Math.floor(BATCH_PARAMS / cols.length));
      for (let i = 0; i < rows.length; i += per) {
        const chunk = rows.slice(i, i + per);
        const values: unknown[] = [];
        const tuples = chunk.map((r) => `(${cols.map((c) => (values.push(r[c] ?? null), `$${values.length}`)).join(", ")})`);
        await dst.query(`INSERT INTO "${t}" (${list}) VALUES ${tuples.join(", ")}`, values);
      }
      log(`${t}: ${rows.length}`);
    }
    // Identity counters carry on after the copied ids.
    const seqs = (await dst.query<{ t: string; c: string }>("SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema = current_schema() AND (is_identity = 'YES' OR column_default LIKE 'nextval%')")).rows;
    for (const s of seqs) await dst.query(`SELECT setval(pg_get_serial_sequence('"${s.t}"', '${s.c}'), GREATEST((SELECT MAX("${s.c}") FROM "${s.t}"), 1), (SELECT COUNT(*) > 0 FROM "${s.t}"))`);
    await dst.query("COMMIT");

    const wrong: string[] = [];
    for (const t of tables) {
      const [x, y] = [(await src.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM "${t}"`)).rows[0].n, Number((await dst.query(`SELECT COUNT(*) AS n FROM "${t}"`)).rows[0].n)];
      if (x !== y) wrong.push(`${t}: ${x} in dev, ${y} copied`);
    }
    if (wrong.length) throw new Error(`Counts differ:\n${wrong.join("\n")}`);
    log(`All ${tables.length} tables match.`);
  } catch (err) {
    await dst.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    await dst.end();
    await src.close();
    rmSync(copy, { recursive: true, force: true });
  }
}

if (process.argv[1]?.endsWith("pglite-to-postgres.ts")) {
  const url = process.env.DATABASE_URL;
  const from = path.resolve(arg("--from") ?? process.env.APP_PGLITE_DIR ?? path.join(homedir(), ".trading-journal-dev", "pglite"));
  if (!url) {
    console.error("Set DATABASE_URL to the target Postgres.");
    process.exit(2);
  }
  pgliteToPostgres(from, url)
    .then(() => console.log(`Done. ${from} was not changed.`))
    .catch((err) => {
      console.error(err instanceof Error ? err.message : err);
      process.exitCode = 1;
    });
}
