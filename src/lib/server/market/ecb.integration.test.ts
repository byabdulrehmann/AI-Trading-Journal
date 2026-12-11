import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

/** Real Postgres (PGlite, in memory) and a fake rates service. Never touches data/ or the network. */
process.env.APP_PGLITE_DIR = "memory://";
process.env.APP_STORAGE_DIR = mkdtempSync(path.join(tmpdir(), "jarvis-ecb-"));

const { ecbCloses, ecbError, refreshEcb } = await import("./ecb");
const { run } = await import("../db");

let answer: () => Response = () => Response.json({});
let asked = "";
globalThis.fetch = (async (input: string | URL) => {
  asked = String(input);
  return answer();
}) as typeof fetch;
const again = () => run("DELETE FROM settings WHERE key = 'claim:ecb'");

test("saves the euro rates and derives each pair from them", async () => {
  answer = () => Response.json({ base: "EUR", rates: {
    "2026-12-01": { USD: 1.1, JPY: 165, GBP: 0.85, CHF: 0.95, CAD: 1.5, AUD: 1.7, NZD: 1.85 },
    "2026-12-02": { USD: 1.12, JPY: 168, GBP: "bad" },
    "not-a-date": { USD: 9 },
  } });
  await refreshEcb();
  assert.match(asked, /^https:\/\/api\.frankfurter\.dev\/v1\/\d{4}-\d{2}-\d{2}\.\.\?base=EUR&symbols=USD,GBP,JPY,CHF,CAD,AUD,NZD$/);
  const closes = await ecbCloses(["EURUSD", "USDJPY", "GBPUSD", "XAUUSD"]);
  assert.deepEqual(closes.get("EURUSD")!.map((c) => c.c), [1.1, 1.12]);
  assert.deepEqual(closes.get("USDJPY")!.map((c) => Math.round(c.c * 100) / 100), [150, 150]); // 165 ÷ 1.1, 168 ÷ 1.12
  assert.equal(closes.get("GBPUSD")!.length, 1, "the day with a bad GBP rate is skipped for GBP pairs");
  assert.equal(closes.has("XAUUSD"), false, "the ECB has no gold");
});

test("asks only for days after the newest one saved, and a failure keeps what's saved", async () => {
  await again();
  answer = () => new Response("down", { status: 503 });
  await refreshEcb();
  assert.match(asked, /\/v1\/2026-12-03\.\./);
  assert.match((await ecbError()) ?? "", /503/);
  assert.equal((await ecbCloses(["EURUSD"])).get("EURUSD")!.length, 2);
});

test("at most once a day", async () => {
  asked = "";
  await refreshEcb();
  assert.equal(asked, "", "the failed attempt holds the next try for an hour");
});
