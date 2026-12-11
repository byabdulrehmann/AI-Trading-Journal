import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { PairPositioning } from "@/lib/domain/positioning";

/** Real Postgres (PGlite, in memory). Never touches data/. */
process.env.APP_PGLITE_DIR = "memory://";
process.env.APP_STORAGE_DIR = mkdtempSync(path.join(tmpdir(), "jarvis-scores-"));

const { saveScores, scoreHistory } = await import("./score-history");
const { createUser } = await import("../auth");

const m = (symbol: string, score: number): PairPositioning => ({ symbol, base: symbol, quote: "", cot: score, macro: null, surprise: null, seasonal: null, trend: null, score, bias: "neutral" });

test("one score per market per day, the first look's, kept per user", async () => {
  const a = ((await createUser("a@example.test", "correct horse battery", "")) as { id: number }).id;
  const b = ((await createUser("b@example.test", "another long password", "")) as { id: number }).id;
  const day1 = new Date("2026-12-01T09:00:00Z");
  await saveScores(a, [m("EURUSD", 0.4), m("WTI", -0.2)], day1);
  await saveScores(a, [m("EURUSD", 0.9)], new Date("2026-12-01T18:00:00Z"));
  await saveScores(a, [m("EURUSD", 0.5)], new Date("2026-12-02T09:00:00Z"));
  const history = await scoreHistory(a, new Date("2026-12-03T00:00:00Z"));
  assert.deepEqual(history.EURUSD, [{ date: "2026-12-01", score: 0.4 }, { date: "2026-12-02", score: 0.5 }]);
  assert.deepEqual(history.WTI, [{ date: "2026-12-01", score: -0.2 }]);
  assert.deepEqual(await scoreHistory(b, new Date("2026-12-03T00:00:00Z")), {}, "another user sees none of it");
});
