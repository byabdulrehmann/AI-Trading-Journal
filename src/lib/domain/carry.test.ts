import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { carryFor, rankByCarry } from "./carry";

const rates = [
  { key: "USD", rate: 4.33, date: "2026-11-07" },
  { key: "EUR", rate: 2.15, date: "2026-10-30" },
  { key: "JPY", rate: 0.5, date: "2026-11-01" },
  { key: "GBP", rate: 4.25, date: "2026-11-06" },
  { key: "CHF", rate: null, date: null },
];

describe("carry per pair", () => {
  test("positive carry: hold long", () => {
    // 4.33 − 0.5 = 3.83
    const [r] = carryFor(rates, ["USDJPY"]);
    assert.deepEqual(r, { pair: "USDJPY", base: 4.33, quote: 0.5, diff: 3.83, side: "long", asOf: "2026-11-01" });
  });

  test("negative carry: hold short", () => {
    // 2.15 − 4.33 = −2.18
    const [r] = carryFor(rates, ["EURUSD"]);
    assert.equal(r.diff, -2.18);
    assert.equal(r.side, "short");
    assert.equal(r.asOf, "2026-10-30");
  });

  test("under 0.25 points is none", () => {
    // 4.25 − 4.33 = −0.08
    const [r] = carryFor(rates, ["GBPUSD"]);
    assert.equal(r.diff, -0.08);
    assert.equal(r.side, "none");
  });

  test("a missing rate or a metal gives nulls, never a number", () => {
    for (const pair of ["USDCHF", "XAUUSD", "XAGUSD"]) {
      const [r] = carryFor(rates, [pair]);
      assert.equal(r.diff, null);
      assert.equal(r.side, null);
      assert.equal(r.asOf, null);
    }
    assert.equal(carryFor(rates, ["XAUUSD"])[0].quote, 4.33);
  });

  test("ranked by absolute differential, unknowns last", () => {
    const ranked = rankByCarry(carryFor(rates, ["XAUUSD", "GBPUSD", "EURUSD", "USDJPY"]));
    assert.deepEqual(ranked.map((r) => r.pair), ["USDJPY", "EURUSD", "GBPUSD", "XAUUSD"]);
  });
});
