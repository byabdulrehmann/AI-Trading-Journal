import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { TRADINGVIEW_ORIGIN, tradingViewSrc } from "./market-widgets";

test("the chart's settings travel in the hash TradingView's own embed script uses, in the page's theme", () => {
  const url = new URL(tradingViewSrc(true));
  assert.equal(url.origin, TRADINGVIEW_ORIGIN);
  assert.equal(url.pathname, "/embed-widget/advanced-chart/");
  const settings = JSON.parse(decodeURIComponent(url.hash.slice(1)));
  assert.equal(settings.symbol, "OANDA:XAUUSD");
  assert.equal(settings.theme, "dark");
  assert.equal(JSON.parse(decodeURIComponent(new URL(tradingViewSrc(false)).hash.slice(1))).theme, "light");
});

test("the security policy allows exactly the chart's frame, and no scripts from it", () => {
  const proxy = readFileSync(new URL("../proxy.ts", import.meta.url), "utf8");
  assert.match(proxy, new RegExp(`"frame-src ${TRADINGVIEW_ORIGIN}"`));
  assert.doesNotMatch(proxy, /script-src[^\n]*tradingview/);
});
