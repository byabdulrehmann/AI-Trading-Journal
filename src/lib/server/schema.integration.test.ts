import assert from "node:assert/strict";
import { after, test } from "node:test";

process.env.APP_PGLITE_DIR = "memory://";
const { all, closeDb, one } = await import("./db");
after(closeDb);

test("every foreign key has an index that starts with its columns, so deletes and per-user lists never scan a table", async () => {
  await one("SELECT 1"); // applies every migration
  const missing = await all<{ fk: string }>(`
    SELECT c.conrelid::regclass::text || '(' || array_to_string(ARRAY(SELECT attname FROM pg_attribute WHERE attrelid = c.conrelid AND attnum = ANY(c.conkey)), ',') || ')' AS fk
    FROM pg_constraint c
    WHERE c.contype = 'f'
      AND NOT EXISTS (
        SELECT 1 FROM pg_index i
        WHERE i.indrelid = c.conrelid AND (i.indkey::int2[])[0:array_length(c.conkey, 1) - 1] @> c.conkey AND (i.indkey::int2[])[0] = c.conkey[1])
    ORDER BY 1`);
  assert.deepEqual(missing.map((r) => r.fk), []);
});
