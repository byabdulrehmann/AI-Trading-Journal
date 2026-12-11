import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";

/** An in-memory database and a fake DBnomics serving a recorded response. Never touches data/ or the network. */
process.env.APP_PGLITE_DIR = "memory://";
process.env.APP_STORAGE_DIR = mkdtempSync(path.join(tmpdir(), "jarvis-dbnomics-"));

const { refreshDbnomics } = await import("./dbnomics");
const { all, getSetting, run } = await import("../db");

const FIXTURE = readFileSync(new URL("./dbnomics.fixture.json", import.meta.url), "utf8");
let failing: (url: string) => boolean = () => false;
globalThis.fetch = (async (input: string | URL) => {
  const url = String(input);
  if (failing(url)) return Response.json({ message: "Series not found" }, { status: 404 });
  return new Response(FIXTURE, { headers: { "content-type": "application/json" } });
}) as typeof fetch;

const ONS = "dbn:ONS/MM23/D7G7.M";
const rows = async (id: string) => (await all("SELECT date, value FROM fred_observations WHERE series_id = ? ORDER BY date", id)) as { date: string; value: number }[];
const due = () => run("DELETE FROM settings WHERE key IN ('dbnomics:fetched', 'claim:dbnomics')");

describe("DBnomics refresh", () => {
  test("readings are parsed and saved under dbn: ids; a series it won't send is named", async () => {
    failing = (url) => url.includes("RBA/G1/GCPIAGYP");
    await due();
    await refreshDbnomics();
    assert.deepEqual(await rows(ONS), [
      { date: "2026-07-01", value: 2.9 },
      { date: "2026-08-01", value: 3.1 },
      { date: "2026-09-01", value: 3.5 },
      { date: "2026-10-01", value: 3.6 },
    ], "the NA reading is skipped");
    assert.equal((await rows("dbn:Eurostat/une_rt_m/M.SA.TOTAL.PC_ACT.T.EA21")).length, 4, "euro-area unemployment too");
    assert.equal((await rows("dbn:RBA/G1/GCPIAGYP")).length, 0);
    assert.equal((await rows("D7G7.M")).length, 0, "nothing saved without the prefix");
    assert.equal(await getSetting("dbnomics:error"), "DBnomics didn't send RBA/G1/GCPIAGYP.");
  });

  test("at most daily, and a failure keeps the saved readings", async () => {
    failing = () => true;
    await refreshDbnomics();
    assert.equal(await getSetting("dbnomics:error"), "DBnomics didn't send RBA/G1/GCPIAGYP.", "not fetched again the same day");
    await due();
    await refreshDbnomics();
    assert.equal((await rows(ONS)).length, 4);
    assert.equal(await getSetting("dbnomics:error"), "Couldn't reach DBnomics.");
    assert.equal(await getSetting("dbnomics:fetched"), null, "nothing came in: tried again later");
  });
});
