import assert from "node:assert/strict";
import { test } from "node:test";
import type { PairPositioning } from "./positioning";
import { topSetups } from "./setups";

const m = (symbol: string, score: number, parts: Partial<PairPositioning>): PairPositioning => ({
  symbol, base: symbol, quote: "", cot: 0, macro: null, surprise: null, seasonal: null, trend: null, ...parts, score,
  bias: score > 0.15 ? "bullish" : score < -0.15 ? "bearish" : "neutral",
});

test("the strongest scores whose parts mostly agree, strongest first", () => {
  const out = topSetups([
    m("EURUSD", 0.4, { cot: 0.6, trend: 0.2 }), // 2 of 2 agree
    m("USDJPY", -0.6, { cot: -0.9, macro: -0.5, trend: 0.1 }), // 2 of 3
    m("GBPUSD", 0.5, { cot: 1, macro: -0.2, trend: -0.1 }), // 1 of 3: one strong part, not a setup
    m("AUDUSD", 0.2, { cot: 0.2, trend: 0.2 }), // too weak
    m("WTI", 0.9, { cot: 0.9 }), // a single part
  ]);
  assert.deepEqual(out.map((s) => [s.symbol, s.bias, s.agree, s.of]), [["USDJPY", "bearish", 2, 3], ["EURUSD", "bullish", 2, 2]]);
  assert.deepEqual(out[0].reasons, ["positioning against", "macro against", "trend for"]);
});

test("at most three", () => {
  const many = ["A", "B", "C", "D"].map((s, i) => m(s, 0.5 + i / 10, { cot: 0.5, trend: 0.5 }));
  assert.deepEqual(topSetups(many).map((s) => s.symbol), ["D", "C", "B"]);
});
