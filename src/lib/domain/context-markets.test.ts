import assert from "node:assert/strict";
import { test } from "node:test";
import { contextMarket } from "./context-markets";

test("broker symbols map to the Market page's markets, and nothing else does", () => {
  assert.equal(contextMarket("XAUUSD.m"), "XAUUSD");
  assert.equal(contextMarket("GOLD"), "XAUUSD");
  assert.equal(contextMarket("EURUSDpro"), "EURUSD");
  assert.equal(contextMarket("NAS100"), "US100");
  assert.equal(contextMarket("US500.cash"), "US500");
  assert.equal(contextMarket("USOIL"), "WTI");
  assert.equal(contextMarket("BTCUSD"), "BTC");
  assert.equal(contextMarket("EURNOK"), null, "a real pair the page doesn't score");
  assert.equal(contextMarket("AAPL"), null);
});
